# pholly-figma-mcp

Local-first MCP bridge for live Figma documents. A Figma plugin and a local WebSocket server connect your MCP client to your design files without using the Figma REST API.

See [CHANGELOG.md](CHANGELOG.md) for release history.

## Status

`0.4.0` (server: `0.4.0`, plugin package: `0.3.0`) adds configuration schema v1, multi-provider profiles, hot reload, diagnostics, secure secret references, a compact themed plugin window, and an expanded design-tool surface. See [CHANGELOG.md](CHANGELOG.md) and [docs/config.md](docs/config.md) for the configuration guide and release history. For the version npm currently serves, run `npm view @mubizzu/pholly-figma-mcp version`.

The source supports MCP stdio, the live plugin bridge, multi-file routing, 62 tools covering document/style/variable inspection, common node editing, image creation, component and instance authoring, variable creation and binding, batch edits, declarative tree rendering, gradients, effects, strokes, visibility, search, screenshots, design-token extraction, and an optional in-plugin assistant (`360×575` plugin window).

## Build and run

```bash
npm install
npm run build          # compiles the packages and copies the plugin into apps/server/plugin
npm run setup          # creates ./pholly-figma-plugin with the bridge token and port stamped in
```

Import `pholly-figma-plugin/manifest.json` into Figma through **Plugins → Development → Import plugin from manifest**, then run it in a design file. `setup` is required: it stamps the machine's bridge token and the bridge port into the plugin.

If the token or port changes, run `setup` again, delete the old entry under **Plugins → Development**, and re-import. Figma caches a development plugin by id, and the id changes when the token changes.

```bash
# Inspect the stamped plugin ID suffix and allowed port without printing secrets
cat pholly-figma-plugin/manifest.json

# Start the bridge on the custom port (runs in the foreground; leave this shell open)
PHOLLY_PORT=1996 npm start

# In a second shell, re-stamp the plugin for that port (or a different token or target directory)
PHOLLY_PORT=1996 node apps/server/dist/index.js setup pholly-figma-plugin
```

```json
{
  "pholly-figma": {
    "type": "local",
    "command": ["node", "/absolute/path/to/pholly-figma-mcp/apps/server/dist/index.js"],
    "enabled": true
  }
}
```

For clients that use `command`/`args` (for example Codex-style JSON):

```json
{
  "pholly-figma": {
    "command": "node",
    "args": ["/absolute/path/to/pholly-figma-mcp/apps/server/dist/index.js"]
  }
}
```

Codex itself normally uses TOML. Use the same command and arguments in whichever shape your client documents. Claude Code, Claude Desktop, Cursor, VS Code, Gemini CLI, and Warp are not shipped with a config file; they need the same `node <abs>/apps/server/dist/index.js` stdio entry.

Your MCP client starts the server automatically. For bridge-only debugging you may run `npm start`; do not also launch a second manual copy unless you are testing follower behavior. The default port is `1995` (override with `PHOLLY_PORT`). `/ping` and `/prove` are open; `/files`, `/config`, `/rpc`, and `/mcp` require the bearer token, and `/ws` uses the mutual plugin handshake. Check the default with `curl http://127.0.0.1:1995/ping`.

## Check the bridge and the plugin

A running bridge and a connected Figma plugin are separate states. An MCP client showing "connected" only means the stdio server started; it does not mean the plugin registered.

```bash
# Is the bridge process and port up?
pgrep -af 'apps/server/dist/index.js'
ss -ltnp | grep 1995

# Check parent processes (useful if an MCP client auto-respawns the bridge)
ps -o pid,ppid,comm,args -p $(pgrep -d, -f 'apps/server/dist/index.js')

# Bridge health. "files" is the number of registered plugins.
curl -fsS http://127.0.0.1:1995/ping

# Confirm port 1995 is free after stopping the bridge
curl -s http://127.0.0.1:1995/ping || echo "port 1995 is free"

# Which files are registered? Requires the bearer token.
TOKEN=$(cat "${XDG_CONFIG_HOME:-$HOME/.config}/pholly-figma-mcp/token")
curl -fsS -H "Authorization: Bearer $TOKEN" http://127.0.0.1:1995/files
```

Interpretation:

- No listener, or `curl` fails: the bridge is not running.
- `{"ok":true,"files":0,...}` or `/files` returning `[]`: the bridge is up, but no plugin is connected.
- `files:1` and one `/files` entry: the plugin is connected. With `files:2+`, pass the matching `fileKey` to tools.
- If the plugin says "Connected" but `/files` is empty, the plugin and bridge are not talking to the same bridge.

Start it manually when debugging:

```bash
npm start
# or detached, with a log:
nohup npm start >/tmp/pholly-start.log 2>&1 &
tail -f /tmp/pholly-start.log
```

Stop the manual bridge with `pkill -f 'apps/server/dist/index.js'` or the PID from `pgrep`. If `npm start` prints `using existing bridge`, another bridge already owns the port; do not start a second one. Normally, let the MCP client start the server. If the plugin was opened before the bridge, run it again after the bridge is listening.

If Figma runs on Windows and the bridge runs in WSL, verify reachability from Windows with `curl.exe http://localhost:1995/ping`. A failure there is a WSL networking issue, not a plugin issue; see [WSL](#wsl).

## Prompt from Figma

The plugin also has an in-plugin assistant box, so you can work directly inside Figma. The agent loop runs in the local bridge and calls the same tools through the same plugin connection using an OpenAI-compatible `/chat/completions` provider with tool calling.

### Fast Setup via CLI

In a local repo checkout (without a global install or `npm link -w @mubizzu/pholly-figma-mcp`), run the CLI directly with `node apps/server/dist/index.js`:

```bash
node apps/server/dist/index.js config init
node apps/server/dist/index.js config path
node apps/server/dist/index.js config show
node apps/server/dist/index.js config test
node apps/server/dist/index.js config migrate-key --profile <name>
node apps/server/dist/index.js doctor
```

If `pholly-figma-mcp` is installed globally, you can invoke it directly:

```bash
pholly-figma-mcp config init
```

Or configure a profile directly:

```bash
pholly-figma-mcp config set --profile openai --base-url https://api.openai.com/v1 --model gpt-4.1-mini
pholly-figma-mcp config set-key --profile openai    # securely stores key in OS keychain
pholly-figma-mcp config test                        # verifies provider connectivity
pholly-figma-mcp doctor                             # runs system & config diagnostics
```

Hot reload is enabled by default: switching profiles (`pholly-figma-mcp config use <profile>`) or updating models is picked up live by the bridge without needing a restart.

See [docs/config.md](docs/config.md) for the complete CLI manual, secret reference types, and schema details.

Environment variables (`PHOLLY_LLM_BASE_URL`, `PHOLLY_LLM_API_KEY`, `PHOLLY_LLM_MODEL`, `PHOLLY_LLM_MAX_ITERATIONS`, `PHOLLY_LLM_PROFILE`) and legacy single-object `config.json` remain fully supported and override file defaults.

For a local model, point `baseUrl` at its OpenAI-compatible endpoint, for example `http://127.0.0.1:11434/v1` for Ollama. Loopback providers may omit `apiKey`; non-loopback providers require one. Use `config.json` when multiple MCP clients may start the bridge, because the process that owns the port, not every client, serves the plugin.

The plugin shows the model name when connected. Replies render Markdown (headings, lists, tables, code, and links); raw HTML stays text, and links are limited to `http(s)` and `mailto`. One prompt runs per file at a time (up to `8,000` characters, with up to `200` selected node IDs attached; `24` tool rounds by default, configurable `1–40`). Assistant output is capped at `250,000` characters, tool results at `16,000` characters, and in-memory history at `200,000` characters. The Stop button aborts the current run, and New chat clears the in-memory history. The assistant blocks `delete_nodes`, `undo`, `redo`, `list_files`, `commit_undo`, `clear_changes`, `export_selection_assets`, `save_screenshots`, and `create_image`, forces `confirmDelete: false` on `render_design`, and applies the same rule inside `batch`. Screenshots are not sent to the model, so the assistant works from the textual inspection data.

The key stays in the bridge process and config file. It is never stamped into the plugin. The plugin only talks to the local WebSocket; the bridge calls the provider directly.

## Architecture

```text
MCP client ──stdio──> Node server ──WebSocket──> Figma plugin ──> Figma Plugin API
                           │
                           └──HTTPS──> OpenAI-compatible provider (optional prompt box)
```

The project is MIT licensed. See [SECURITY.md](SECURITY.md) for how to report a vulnerability and [CONTRIBUTING.md](CONTRIBUTING.md) for the development and release process.

## Notable tools

- `inspect_selection` returns a detailed textual UI specification and an optional native screenshot.
- `export_selection_assets` extracts raster fills and vector candidates into a project-relative directory (`public/figma-assets` by default; `25 MB` per asset, `100 MB` total bundle cap), without overwriting different existing files.
- `render_design` creates or reconciles a nested design tree. Use stable `key` values with `mode: "reconcile"`. Reconcile deletes keyed children that are present in the parent but absent from a supplied `children` array only when `confirmDelete: true`; otherwise it refuses before changing anything. Omitting `children` deletes nothing.
- `create_component`, `create_instance`, `set_instance_properties`, `swap_instance_component`, `detach_instance`, and `reset_instance_overrides` cover the common component workflow; `get_components` lists local components by name.
- Style authoring: `create_style` and `update_style` create or patch local PAINT, TEXT, and EFFECT styles, including paint variables, font metrics, and effects. `rename_style` renames paint, text, effect, or grid styles by ID or unique name; `get_styles` accepts a `type` and name `query` to keep large style libraries readable.
- Structure: `create_svg` imports SVG markup as native layers, `boolean_operation` combines nodes with UNION, SUBTRACT, INTERSECT, or EXCLUDE, and `manage_pages` lists, creates, switches, and renames pages.
- `create_variable_collection`, `create_variable`, `set_variable_values`, and `bind_variable` cover local tokens, and `get_library_variables` lists variables from team libraries enabled in the file (using the `teamlibrary` plugin permission) so `bind_variable` or `set_solid_fill` can import and bind them by key. COLOR variables accept a hex string or an `{r,g,b,a}` object. `bind_variable` also unbinds (omit `variableId`, pass `null`, or set `unbind: true`), binds paint colors with `paintIndex`, and targets text ranges with `start`/`end`.
- `batch` runs non-destructive operations in sequence. Each operation is `{method, params}`, and `continueOnError: true` returns per-operation results instead of stopping at the first failure. It rejects `delete_nodes`, nested `batch`, `undo`, `commit_undo`, `clear_changes`, `create_image`, `export_selection_assets`, `save_screenshots`, and `list_files`. A failed operation still leaves earlier operations applied, so keep batches small and idempotent where it matters.
- `validate_design` checks a tree before rendering it. `commitUndo: false` on `render_design` skips the undo snapshot; the default commits one step.
- Editing: `set_gradient_fill`, `set_effects`, `set_stroke_properties`, `set_node_visibility`, `set_solid_fill` (hex or rgba), and `set_text_properties` (font, size, alignment, color, and bounds). `set_node_properties` accepts individual corner radii, constraints, alignment/sizing, and style links, and `set_text_properties` also accepts style links, text variable fields, ranges, and `unbindVariables`. Mixed-font text is loaded per range rather than through a single `fontName`.
- Search: `find_nodes` matches by name and can also filter by `styleId`, `variableId`, or solid `color`; `find_text` matches content. Both accept substring or `/regex/` patterns, an optional type filter (`find_nodes`), and a page (`limit` up to `200`, default `50`). Patterns are capped at `80` characters.
- Session: `get_path`, `undo`, `redo` (always reports that the Plugin API has no redo), `get_changes` (supports `sinceSeq`/`sinceCommits` snapshots and returns `commitCount` for per-run undo), `clear_changes`, and `commit_undo`. `undo` triggers the editor undo; it is not scoped to the bridge, so it can undo the user's last edit.
- Export and analysis: `save_screenshots` writes explicit node lists to `public/figma-screenshots/`, and `extract_design_tokens` summarizes a page's typography, colors, radii, spacing, and opacities, plus the `usedStyles` and `usedVariables` actually applied (`maxNodes` defaults to `2,000`, max `10,000`).
- Inspection values: `get_styles` includes the paint, font, effect, and grid payloads. `get_selection`, `get_node`, and `get_design_context` accept `includeDetails` and `fields` to bound or project their payloads; `get_design_context` errors on an unknown node id instead of silently returning the page.

## First-use checklist

1. Run `npm install && npm run build && npm run setup`.
2. Import `pholly-figma-plugin/manifest.json` into Figma.
3. Run the plugin in every file the agent should access.
4. Optional: run `pholly-figma-mcp config init` (reloads live in `config.json`), or set `PHOLLY_LLM_*` environment variables and restart the bridge, to use the prompt box inside Figma.
5. Restart the MCP client after adding the configuration.
6. Ask the agent to call `list_files`; pass the returned `fileKey` for multi-file work.

The plugin must be running in Figma's Design editor for write operations. Dev Mode is not an editor target in the manifest, so the plugin is not available there.

## Security

The bridge is local-first and locked down by default:

- The HTTP server and WebSocket bridge bind to `127.0.0.1` and `::1` only. The IPv6 listener is best effort, so the plugin keeps working on IPv4-only machines.
- A per-machine bearer token guards `/files`, `/config`, `/rpc`, and `/mcp`. The token lives at `$XDG_CONFIG_HOME/pholly-figma-mcp/token` (falling back to `~/.config/pholly-figma-mcp/token`) and can be overridden with `PHOLLY_TOKEN`.
- The plugin proves it knows the token with an HMAC challenge. The raw token is not sent on the WebSocket.
- The server also proves it knows the token: `ready` carries a MAC over both the plugin's challenge nonce and a server nonce that the plugin sent. Until that MAC verifies, the plugin drops any frame with a `method`. A process that merely accepts `ws://localhost:1995` cannot make the plugin read or edit a document.
- Setup stamps `ws://localhost:<port>` and the matching `networkAccess` allowlist into the plugin, so a non-default `PHOLLY_PORT` still matches. The host name is `localhost` because Figma's manifest validator rejects IP literals in `allowedDomains`; the server binds both loopback addresses so the name cannot split across IPv4 and IPv6.
- MAC domains are separate for `prove`, `hello`, and `ready`. A `/prove` MAC cannot register a plugin, and the file key `leader` is reserved and rejected.
- HTTP requests with a missing or non-local `Host` header are refused (blocks DNS rebinding), and WebSocket upgrades from non-local `Origin`s are rejected.
- A connected file key can only be claimed by the plugin that currently owns it. A second window is told the file is busy.
- `create_image` fetches http(s) images in the bridge and blocks loopback, private, link-local, and metadata addresses on the first request and on every redirect (max `5` redirects), with a `15 MB` cap. Set `PHOLLY_ALLOW_PRIVATE_IMAGE_HOSTS=1` only if you deliberately need a local image server.
- Exported assets and screenshots must stay inside the server process working directory after resolving symlinks. Identical bytes are deduplicated; different bytes are never overwritten.
- On Windows, `0600` is not an ACL. `setup` and the token file additionally restrict access to the current user with `icacls` (`/inheritance:r`, one full-control entry). This is best effort; check the ACL if the machine is shared.
- On Unix, the config directory is mode `0700` and the token is mode `0600`. On Windows, treat that as advisory and rely on the ACL.

A process that binds port 1995 before the bridge still receives the plugin connection for as long as it holds the port, but it cannot pass the `ready` MAC, so the plugin will not run a command for it. A follower process re-proves the leader before every send and stops if the proof fails.

### Privacy

This bridge does not send telemetry. When an agent calls an inspection or export tool, the node tree, text, and images from the open Figma file are returned to the MCP client over stdio. Whatever model or service that client uses receives that data. When you use the in-plugin prompt box, the bridge sends the prompt and tool results to the provider configured in `PHOLLY_LLM_*` or `config.json` instead. Review your client's and provider's data handling before running this on confidential files. The bridge does not call Figma's REST API and does not send design data to Figma.

## Requirements

- Node.js >= 20. The compiled server runs on Node 20; tests use `tsx` so they do not require Node's experimental type stripping.
- The Figma desktop app with the plugin running for write operations. Figma web may block a `ws://localhost` connection under its own network policy; this was not verified.

## WSL

If the MCP client and the bridge run inside WSL and Figma runs on Windows, Windows `127.0.0.1` is not automatically the WSL loopback. Either run the server on the Windows side, or enable WSL localhost forwarding/mirrored networking and verify `curl http://127.0.0.1:1995/ping` from Windows before importing the plugin. The plugin is stamped with the port it should dial, not with a host, so the forwarding must make that port reachable.

## Troubleshooting

- **Plugin loops between "Connecting…" and "Disconnected · retrying"**: the imported plugin is stale or was stamped with another token. Delete it under **Plugins → Development**, run `setup`, and re-import the generated `pholly-figma-plugin/manifest.json`.
- **`list_files` returns `[]`**: check `curl -fsS http://127.0.0.1:1995/ping`; if `files` is `0`, the bridge is up but the plugin is not registered. Run the plugin in a design file and wait for the status chip to show "Connected".
- **Plugin says "Connected" but tools return no file**: the plugin and the MCP client are connected to different bridge processes, or the bridge restarted. Run `list_files` again and check `/ping`.
- **Plugin says "Bridge unavailable"**: nothing is listening on the stamped port. Start the bridge, then check the port or the WSL note above.
- **Bridge rejected this token**: the imported plugin was stamped for a different token, or the plugin was imported from an unstamped `dist/` build. Re-run `setup` on the same machine the bridge runs on, then re-import.
- **`create_image` rejects a local URL**: that is intentional. Use a public URL, inline the bytes as a data URI, or set `PHOLLY_ALLOW_PRIVATE_IMAGE_HOSTS=1` for a trusted local server.
- **`render_design` refuses to delete**: pass `confirmDelete: true` only when the reconcile tree is intentional. Omitting `children` never deletes anything.

## Packaging

The server package is `@mubizzu/pholly-figma-mcp`. `npm run pack` produces a tarball for `0.4.0` containing:

- `dist/` — the compiled MCP server with the `pholly-figma-mcp` binary
- `plugin/` — the bundled Figma plugin (`code.js`, `ui.html`, `manifest.json`)
- `LICENSE` — the MIT text

The `setup` subcommand copies the bundled plugin into a project, stamps the machine bridge token and port into it, and prints the Figma import path:

```bash
pholly-figma-mcp setup [target-dir]   # default target: ./pholly-figma-plugin
```

A published package is configured exactly like any npx server:

```json
{
  "pholly-figma": {
    "type": "local",
    "command": ["npx", "-y", "@mubizzu/pholly-figma-mcp"],
    "enabled": true
  }
}
```

The bridge remains local-first: the plugin in Figma connects to `ws://localhost:<port>` on the same machine. Multiple MCP clients on one machine share the bridge; later starters become followers that proxy to the leader. A follower refuses to send the bearer token to a process that cannot prove it knows it, and re-checks that proof.
