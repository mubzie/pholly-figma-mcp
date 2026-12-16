# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.4.0] - 2026-12-16

> Note: The server package is `0.4.0`. The Figma plugin ships inside it and keeps the `0.3.0` package version. The bridge wire protocol only gained additive frames (`agent-info`, `prompt`, `prompt-cancel`, `prompt-reset`, `agent`), so an existing `0.3.0` plugin keeps working and `PROTOCOL_VERSION` stays `1`.

### Added
- Configuration CLI for profile and secrets management: `config path`, `config show`, `config set`, `config use`, `config unset`, `config set-key`, `config unset-key`, `config migrate-key`, `config test`, `config models`, `config init`, and `doctor`.
- Configuration schema v1 supporting multi-provider profiles (`openai`, `ollama`, `groq`, `deepseek`, `openrouter`, etc.) with atomic writes, `.bak` backups, and owner-only `0600` permissions.
- Secure secret references: `keychain:<profile>`, `env:NAME`, and `file:/path` with lazy resolution at provider-call time and restricted file fallback on headless systems.
- Hot reload: the running bridge detects config changes, debounces, and swaps the provider config before the next prompt without restarting. Connected plugins receive live `agent-info` updates.
- Leader introspection: authenticated `GET /config` endpoint and `config show --remote` with mutual leader proof verification.
- Pre-flight diagnostics: `config test` against `GET /models` (optional `--completion`) and `doctor` checking permissions, JSON validity, network, secret refs, and disk/leader mismatches.
- Secret redaction: API keys are masked as `…abcd` across all CLI commands, logs, and HTTP responses.
- Provider presets for OpenAI, OpenRouter, DeepSeek, Groq, Together AI, Fireworks AI, Ollama, LM Studio, and vLLM.
- Style authoring: `create_style` and `update_style` create or patch local PAINT, TEXT, and EFFECT styles, including paint variables, font metrics, and effects. `rename_style` renames paint, text, effect, or grid styles by ID or unique name, and `get_styles` accepts an optional `type` and name `query`.
- Structure and components: `create_svg` imports SVG markup as native layers, `boolean_operation` combines nodes with UNION, SUBTRACT, INTERSECT, or EXCLUDE, `manage_pages` lists, creates, switches, and renames pages, `get_components` lists local components, and `reset_instance_overrides` returns an instance to its main component.
- Variable and style binding: `bind_variable` also unbinds, binds paint colors with `paintIndex`, and targets text ranges with `start`/`end`. `get_library_variables` lists variables from enabled team libraries (`teamlibrary` manifest permission) so `bind_variable` and `set_solid_fill` can import them by key. `set_node_properties` accepts individual corner radii, constraints, alignment/sizing, and style links. `set_text_properties` accepts style links, text variable fields, ranges, and `unbindVariables`.
- Search and inspection: `find_nodes` filters by name, `styleId`, `variableId`, or solid `color`. `get_selection`, `get_node`, and `get_design_context` accept `includeDetails` and `fields`. `extract_design_tokens` reports the `usedStyles` and `usedVariables` applied on the page.
- `batch` accepts `{method, params}` operations and `continueOnError: true` for per-operation results.
- A per-run change journal: `get_changes` accepts a snapshot (`sinceSeq`, `sinceCommits`) and returns `commitCount`, so the plugin result card can undo exactly the undo stops a run created.
- Assistant replies render Markdown (headings, lists, tables, fenced code, links) from DOM nodes. Raw HTML stays text, and links are limited to `http(s)` and `mailto`.
- In-plugin assistant: a prompt box in the Figma plugin streams an OpenAI-compatible, tool-calling agent loop through the local bridge and the existing plugin tools. Configure it with `PHOLLY_LLM_BASE_URL`, `PHOLLY_LLM_MODEL`, and `PHOLLY_LLM_API_KEY`, or `$XDG_CONFIG_HOME/pholly-figma-mcp/config.json`.
- New `agent-info`, `prompt`, `prompt-cancel`, `prompt-reset`, and `agent` WebSocket frames. Prompts are accepted only from the socket that owns the registered file key.

### Changed
- The plugin window opens at 360×575 with a compact single-row header, bottom-docked composer, and Light/Dark/System themes that follow Figma and the OS.
- Motion: shared easing tokens, hover states gated behind `(hover: hover)` and `(pointer: fine)`, press feedback on every control, a reduced-motion mode that keeps opacity feedback, and entrances for the empty state, result card, tool-step accordion, selection chip, and copy confirmation.
- Tool execution is shared between the MCP `tools/call` path and the in-plugin agent so validation, image inlining, RPC, and asset writes cannot drift.
- The in-plugin assistant defaults to 24 tool rounds (configurable up to 40) and keeps the original task plus the newest user instruction when trimming history.
- The UI version label is stamped from the server package version.

### Fixed
- `config unset --profile` removes the profile from the file again, and the CLI re-reads the file before it reports success (CFG-001).
- Removing the API key from the active profile disables the running assistant instead of continuing with the revoked key. Corrupt or unreadable files still keep the previous config (CFG-002).
- `--config <path>` is honored by the default entry point, `serve`, and the config watcher (CFG-003).
- Interactive `config init` saves under `--profile` when passed and stores the key under the same account (CFG-005).
- The confirm-before-editing row no longer promises a gate that does not exist (UI-002).
- A prompt no longer clears the session-wide change list (UI-003). Assistant text is capped at 250,000 characters with a truncation note, and streamed errors are appended instead of dropped (UI-004).
- Long assistant runs no longer lose the user's original request when the 200k-character history cap is reached. Old tool output is omitted first, then complete turns are dropped, and tool calls never lose their matching tool results.
- `get_changes` guidance now makes clear that the tool only reports edits from the current plugin window, not whether an earlier run made changes.
- Settings → Reconnect closes the previous socket before dialing and walks a bounded `FILE_BUSY` retry budget instead of giving up on the first busy answer. A reconnect dials with the known file key and ignores stale handshake challenges.
- `/regex/` search rejects quantified alternation and backreferences, which could backtrack catastrophically and freeze the plugin thread.
- Markdown caps blockquote nesting, and a failed render no longer leaves a run stuck in the running state with an enabled Stop button.
- `update_style` no longer renames a style when `name` was only used to select it; renames require `newName`.
- `render_design` reconcile errors when an existing keyed layer has a different type instead of silently keeping the old node.
- `set_gradient_fill` sends the `GRADIENT_*` paint type Figma requires; it previously sent the bare family name (`LINEAR`), which Figma rejects.
- The config backup no longer keeps a plaintext `apiKey`, and it is written to a fresh file so a symlink at `config.json.bak` cannot redirect the write.
- Provider error text and tool summaries use the shared redaction rules, so `sk-proj-…`, `sk-ant-…`, and `ghp_…` keys no longer reach the plugin UI.
- An existing token file with loose permissions is tightened to `0600` on read, and the config directory is re-tightened to `0700`.
- `setup --help`, `config --help`, and `doctor --help` print help instead of running the command; `setup --help` previously stamped a plugin into the working directory.
- `PHOLLY_ALLOW_PRIVATE_IMAGE_HOSTS=1` now also allows the `localhost` hostname. Metadata addresses stay blocked.
- A follower re-proves the leader on every request instead of reusing a proof for five seconds.
- A mutating plugin call that throws after applying edits still commits its undo step, so the result card's Undo matches the document.
- `create_instance` accepts optional `x`/`y`, and when it appends to the current page without coordinates it places the instance just to the right of its component (or component set) instead of at the parent origin.
- The published npm package excludes compiled tests.

### Security
- `file:` secret references must resolve inside the Pholly secrets directory after `realpath` and be owner-only `0600` on Unix. Key removal is confined to the same directory (CFG-004).
- The in-plugin assistant cannot call `delete_nodes`, `undo`, `redo`, `list_files`, `commit_undo`, `clear_changes`, `export_selection_assets`, `save_screenshots`, or `create_image`. `render_design` and nested `batch` operations are forced to `confirmDelete: false` (AGT-001).

## [0.3.0] - 2026-10-19

### Security
- The plugin now verifies the server. `ready` carries a MAC over the plugin's challenge nonce and a server nonce, and the plugin drops any `method` frame until that MAC verifies. A local process that accepts `ws://localhost:<port>` can no longer read or edit the open Figma file without the token.
- HMAC purposes are domain-separated (`prove`, `hello`, `ready`). The unauthenticated `/prove` MAC can no longer register a plugin. The file key `leader` is reserved.
- Followers re-prove the leader before every request and stop sending the bearer token if the proof fails.
- `create_image` blocks loopback, private, link-local, and metadata addresses on the first request and on redirects, and caps data URIs. `PHOLLY_ALLOW_PRIVATE_IMAGE_HOSTS=1` is the explicit escape hatch.
- Socket errors are handled, in-flight calls fail on disconnect instead of waiting for the timeout, and the stdio request path catches rejections.
- On Windows, setup and token creation apply an owner-only `icacls` restriction. The README no longer presents `0600` as a Windows control.

### Changed
- BREAKING: the plugin hello is HMAC with a server nonce, so a 0.2.1 plugin cannot talk to a 0.3.0 server, and the reverse. Delete the development plugin entry in Figma and re-import the stamped manifest.
- BREAKING: `render_design` in `reconcile` mode requires `confirmDelete: true` before it deletes keyed children that are absent from a supplied `children` array. Omitting `children` still deletes nothing.
- `render_design` applies text and layout on both create and update, and rejects an unknown `mode` instead of treating it as `append`.
- `set_text_properties` applies `color`. Mixed-font text is loaded per range instead of casting `fontName`.
- `set_auto_layout` accepts both `direction`/`gap` and `mode`/`itemSpacing`.
- `get_design_context` errors on an unknown node id. `get_styles` returns style payloads, not just metadata. `delete_nodes` reports `deleted` and `missing` separately and refuses pages.
- `batch` rejects `create_image`, `export_selection_assets`, `save_screenshots`, `undo`, `commit_undo`, `clear_changes`, and `list_files`, not only `delete_nodes` and nested `batch`.
- `set_solid_fill` honors the alpha in a four- or eight-digit hex color through paint opacity.
- The MCP server echoes a supported client protocol version. Unknown tool names and invalid arguments are rejected before the plugin is called.
- The plugin test script uses `tsx`, so it runs on Node 20 as well as newer versions.
- `setup` stamps the bridge port into the plugin and its `networkAccess` allowlist.
- The root build copies the plugin into `apps/server/plugin`, so the documented clean-clone `setup` works.

### Added
- `enablePrivatePluginApi` in the development manifest, so `figma.fileKey` can be the real file key.
- CI workflow, Dependabot configuration, issue template, and `LICENSE` in the published package.

## [0.2.2] - 2026-09-25

### Fixed
- `create_image` no longer follows a redirect onto a link-local, metadata, or private address, and it stops reading once the body passes 15 MB
- Stamped plugin ids use a hash prefix instead of the first bytes of the bridge token. The dev build keeps the token placeholder and warns to import the setup copy
- Plugin registration that loses the file key race no longer receives `ready`. A dead WebSocket is dropped when it misses a ping, so a reconnect can take the file back
- `undo` calls `figma.triggerUndo()`. `redo` reports that the plugin API has no redo instead of calling a missing method
- Bridge edits are committed to Figma's undo stack once per tool call (`batch` is one step). `render_design` commits unless `commitUndo` is `false`
- `render_design` validates the tree first, rejects unsupported node types instead of creating rectangles, and reconcile removes keyed children that were omitted
- `create_text` loads a font before writing characters and accepts `content`, `characters`, or `text`
- `delete_nodes` accepts only boolean `true`. Document reads clamp depth to 12. `get_node` errors when the id is missing
- Asset and screenshot writes resolve symlinks and refuse a directory that escapes the project
- A second connected file no longer receives edits that omitted `fileKey`
- `create_image` downloads http(s) URLs in the bridge. The plugin allowlist stays limited to localhost

### Security
- Plugin hello is a one-round HMAC challenge. The raw bridge token is no longer sent on the WebSocket
- Follower processes prove the leader knows the token before they send it, and refuse a port 1995 listener that cannot
- `setup` writes the stamped plugin as mode `0600` inside a `0700` directory
- HTTP requests with a missing `Host` header are rejected, including `/ping`

## [0.2.1] - 2026-08-10

### Changed
- Open-sourced under the MIT License; the npm package now carries the `MIT` license,
  repository, homepage, and bugs metadata
- Added `CONTRIBUTING.md` and `SECURITY.md`

## [0.2.0] - 2026-08-10

### Added
- Editing parity tools: `set_gradient_fill` (LINEAR/RADIAL/ANGULAR/DIAMOND with stops and
  transform), `set_effects` (drop/inner shadows, layer/background blurs), `set_stroke_properties`
  (weight, alignment, dash, caps, joins, miter), and `set_node_visibility` (returns previous state)
- `save_screenshots`: batch-export explicit node lists as PNG/JPG into a safe project directory
- Search tools: `find_nodes` and `find_text` (substring or `/regex/`, optional type filter and page)
- Session tools: `get_path`, `undo`, `redo`, `get_changes`, `clear_changes`
- `extract_design_tokens`: summarize page typography, colors, radii, spacing, opacities, and node types
- `set_solid_fill` now accepts hex colors in addition to rgba objects
- Tests for color normalization, tool schemas, and screenshot writing (39 total)

### Fixed
- `set_solid_fill` color alpha is now clamped to the unit range

## [0.1.1] - 2026-08-09

### Added
- `setup` now stamps the per-machine bridge token into both `code.js` and `ui.html`,
  and assigns the plugin a unique per-machine ID
- Rejection logging for unauthorized connections and invalid plugin hellos (masked token)
- Integration and unit tests for token handling, HTTP auth, origin/host checks, and
  registry protection (25 tests total)
- Root `npm run setup` convenience script

### Changed
- Packaged as scoped `@mubizzu/pholly-figma-mcp` with `dist/` + bundled plugin in `files`,
  `prepack` build, and npx-installable `setup`
- Dev flow now imports the `setup`-generated `pholly-figma-plugin/manifest.json`
  (raw build output is no longer an import target)

### Fixed
- `setup` stamped only `ui.html` while Figma actually runs the UI embedded in `code.js`,
  leaving the plugin with the placeholder token and an endless reject loop
- The file-info hello overwrote its own message type, so the real file key never
  registered: `list_files` now returns the true key and the plugin chip reaches "Connected"
- Crash (`EBADF`) when the server was launched from an interactive shell with `nohup`
- Malformed JSON-RPC input lines no longer crash the stdio loop

### Security
- Per-machine bearer token guards `/files`, `/rpc`, `/mcp`, and plugin registration
  (stored at `$XDG_CONFIG_HOME/pholly-figma-mcp/token`, mode `0600`; `PHOLLY_TOKEN` override)
- WebSocket upgrades from non-local `Origin`s are rejected (cross-site WebSocket hijacking)
- HTTP requests with a non-local `Host` header are refused (DNS-rebinding attacks)
- A file key held by a live plugin connection can no longer be hijacked by another connection

## [0.1.0] - 2026-08-09

### Added
- MCP stdio server with a local WebSocket bridge (`localhost:1995`) and follower
  behavior for multiple MCP clients on one machine
- Figma plugin with automatic reconnection
- Design-to-code tooling: `inspect_selection`, `export_selection_assets`,
  `render_design`, `batch`, component/instance authoring, variables, screenshots,
  and node editing
- Multi-file routing via `list_files` / `fileKey`
- Initial npm publication as `@mubizzu/pholly-figma-mcp`
