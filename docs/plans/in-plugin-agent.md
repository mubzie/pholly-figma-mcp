# In-plugin assistant plan

Status: implemented on `feature/in-plugin-agent`. This file records the approved design and the reasons behind it.

Goal: let a designer type a prompt in the Figma plugin window and have the bridge run the agent loop. The MCP client path must keep working unchanged.

## Decisions

- Provider: OpenAI-compatible `POST /chat/completions` with streaming. The key stays on the bridge, never in the plugin or the browser.
- Context: text only. Tool results that contain images are replaced with `[image omitted: vision disabled]`; `inspect_selection` is forced to `includeScreenshot: false`.
- Deletions: hard-blocked in v1. The model cannot see or call `delete_nodes`, `undo`, `redo`, `list_files`, `commit_undo`, or `clear_changes`. `render_design` is forced to `confirmDelete: false`, including inside `batch`.
- History: kept per plugin WebSocket connection, bounded to 200k characters. Trimming preserves the original user request, truncates old tool output before dropping turns, and keeps the newest user instruction. Reopening the plugin starts a fresh conversation. Reset clears the server history and increments a generation so an aborted run cannot write stale history back.
- Concurrency: one active prompt per connection. Cancellation aborts the provider request; the UI shows a Stop button. A reset during a run aborts it without letting the old run repopulate history.
- File binding: the assistant is pinned to the file key of the authenticated plugin connection. `fileKey` is stripped from tool schemas; the bridge injects the bound key.
- Configuration: environment variables or `config.json` only. No keys in the Figma document, plugin UI, or repository.

## Configuration

Environment (highest precedence):

- `PHOLLY_LLM_BASE_URL`: OpenAI-compatible base URL, with or without `/v1`.
- `PHOLLY_LLM_API_KEY`: bearer token. May be omitted only for loopback providers.
- `PHOLLY_LLM_MODEL`: model name.
- `PHOLLY_LLM_MAX_ITERATIONS`: optional, default 24, clamped 1–40.

File: `$XDG_CONFIG_HOME/pholly-figma-mcp/config.json`, falling back to `~/.config/pholly-figma-mcp/config.json`. The bridge sets mode `0600` on Unix and verifies owner-only access on Windows. Environment values override file values.

The bridge logs that the assistant is disabled when configuration is missing. The plugin still connects for MCP work; the composer stays disabled with a setup hint.

## Architecture

```
Figma plugin UI ── prompt/cancel/reset ──> bridge agent loop ──> provider
       ▲                                        │
       └──── agent events / bridge tool calls ──┘
```

The agent loop lives in `apps/server/src/agent.ts`. It reuses the same tools and executor as MCP through `executeBridgeTool` in `apps/server/src/index.ts`. The plugin UI does not call the provider, so no Figma `allowedDomains` change is needed.

Provider requests time out after 120 seconds. Tool output is capped at 16k characters. Provider errors are sanitized and capped at 300 characters. History trimming keeps the first user request, shrinks old tool output first, and drops complete old turns before dropping the newest instruction.

## Protocol

Added in `packages/protocol/src/index.ts`:

- Plugin to bridge: `prompt` (`id`, `text`), `prompt-cancel` (`id`), `prompt-reset`.
- Bridge to plugin: `agent-info` (`configured`, `model`), `agent` (`id`, `event`).
- Events: `text-delta`, `tool-start`, `tool-result`, `done`, `stopped`, `error`.

`agent-info` is sent immediately after the MAC-verified `ready` frame. The plugin ignores assistant messages until it has verified the bridge MAC.

## Tool policy

- Remove `fileKey` from all advertised tool schemas and from `required` arrays.
- Remove all `null` variants; use the non-null type. The underlying validator still accepts `null` for `bind_variable`.
- Block destructive or unscoped tools listed above before execution.
- Reject a `batch` if any operation is blocked.
- Force `confirmDelete: false` on `render_design`, including nested batch operations.
- Convert tool results to text for the model; omit image content.

## UI

The plugin window is 420x620 with a host resize clamp of 320–900. The UI has:

- File/page status, connection state, and model name.
- Transcript with user and assistant bubbles, streaming Markdown rendered from DOM nodes (headings, lists, tables, code, safe links), and tool chips.
- Composer with Enter to send, Shift+Enter for a newline.
- Stop and New chat controls.
- Setup hints for disconnected, unconfigured, busy, and interrupted states.

The prompt box is enabled only when the bridge MAC is verified and `agent-info` reports a configured model.

## Verification

Automated:

- `npm run typecheck`
- `npm test`
- `npm run build`
- `npm run setup` (manual; required before importing the development plugin)

Covered by tests:

- Streaming text and tool calls, argument preparation, blocked tools, batch sanitization, iteration cap, timeout/cancel, provider errors, history trimming.
- Configuration precedence and file permissions.
- End-to-end WebSocket prompt flow, busy rejection, cancel, disconnect, and `agent-info`.
- UI gates and asset markers.

Manual, in Figma:

1. Configure a provider, run `npm run build && npm run setup`, and re-import the plugin.
2. Confirm the composer is enabled and the model name appears.
3. Prompt an inspection and a small edit; confirm tool chips and the final summary.
4. Stop a long prompt; confirm no stale history on the next prompt.
5. Start a new chat; confirm the transcript and server history reset.
6. Confirm the MCP client can still call tools while the prompt box is present.
7. Unset the provider, restart the bridge, and confirm the composer is disabled with a hint.

## Known limits

- One active prompt per plugin connection; no queue.
- History is not persisted across plugin reloads or reconnects.
- No vision, no deletions, and no changes outside the bound file.
- In-plugin prompts require the bridge process that owns the port; a follower instance does not serve prompts.
- Provider must support OpenAI-style streaming tool calls.
