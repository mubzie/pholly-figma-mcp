# pholly-figma-mcp

Local-first MCP bridge for reading and editing live Figma documents. A Figma plugin (`360×575` window) and a local WebSocket server connect your MCP client to your design files without using Figma REST API requests.

`0.4.0` (server: `0.4.0`, plugin package: `0.3.0`). See the repository [README](../../README.md) and [CHANGELOG](../../CHANGELOG.md) for release history.

## Quick start

1. Install and set up the Figma plugin:

   ```bash
   npx -y @mubizzu/pholly-figma-mcp setup
   ```

   This copies the plugin into `./pholly-figma-plugin/` and stamps it with your machine's bridge token and port (default `1995`, override with `PHOLLY_PORT`). Each machine gets its own token and plugin ID. Import its `manifest.json` in Figma via **Plugins → Development → Import plugin from manifest**, then run the plugin in the design file you want to share with your agent.

2. Configure the MCP server in your client (opencode, codex, etc.):

   ```json
   {
     "pholly-figma": {
       "type": "local",
       "command": ["npx", "-y", "@mubizzu/pholly-figma-mcp"],
       "enabled": true
     }
   }
   ```

   For a stable offline setup, install globally instead: `npm install -g @mubizzu/pholly-figma-mcp`, then use `"command": ["pholly-figma-mcp"]`.

3. Restart your MCP client, then ask your agent to call `list_files`, pick the returned `fileKey`, and use `get_metadata`, `get_selection`, `inspect_selection`, `render_design`, and the other tools.

## Prompt from Figma

The plugin has a prompt box that runs an agent loop inside the bridge, so you can edit without switching to the MCP client. Run the interactive setup wizard or configure a profile via the CLI:

```bash
pholly-figma-mcp config init
# or configure a profile directly:
pholly-figma-mcp config set --profile openai --base-url https://api.openai.com/v1 --model gpt-4.1-mini
pholly-figma-mcp config set-key --profile openai
pholly-figma-mcp config test
pholly-figma-mcp doctor
```

Configuration lives in `$XDG_CONFIG_HOME/pholly-figma-mcp/config.json` (fallback `~/.config/pholly-figma-mcp/config.json`), using schema v1 with profiles and secure secret references (`keychain:<account>`, `env:NAME`, `file:/path`):

```json
{
  "version": 1,
  "llm": {
    "active": "openai",
    "maxIterations": 24,
    "profiles": {
      "openai": {
        "baseUrl": "https://api.openai.com/v1",
        "model": "gpt-4.1-mini",
        "apiKeyRef": "keychain:openai"
      }
    }
  }
}
```

Changes to `config.json` hot-reload automatically without restarting the bridge. Environment variables (`PHOLLY_LLM_BASE_URL`, `PHOLLY_LLM_API_KEY`, `PHOLLY_LLM_MODEL`, `PHOLLY_LLM_MAX_ITERATIONS`, `PHOLLY_LLM_PROFILE`) and legacy single-object `config.json` remain supported and override file defaults. Loopback providers such as Ollama (`http://127.0.0.1:11434/v1`) may omit the key.

See [docs/config.md](../../docs/config.md) for the full CLI manual, presets, and secret reference rules.

Prompts are capped at `8,000` characters (with up to `200` selected node IDs attached), `maxIterations` defaults to `24` (range `1–40`), assistant output is capped at `250,000` characters, tool results at `16,000` characters, and in-memory history at `200,000` characters. Replies render Markdown without executing raw HTML, and links are limited to `http(s)` and `mailto`. The assistant blocks `delete_nodes`, `undo`, `redo`, `list_files`, `commit_undo`, `clear_changes`, `export_selection_assets`, `save_screenshots`, and `create_image`, forces `confirmDelete: false` on `render_design` and inside `batch`, and does not send screenshots to the model.

## Toolset overview (62 tools)

- **Inspection (12)**: `list_files`, `get_metadata`, `get_document`, `get_selection`, `inspect_selection` (design-to-code spec + screenshot), `get_node`, `get_design_context`, `get_styles`, `get_variable_defs`, `get_library_variables`, `get_components`, `get_path`
- **Editing (11)**: `set_node_properties`, `set_text_content`, `set_text_properties`, `set_solid_fill`, `set_gradient_fill`, `set_effects`, `set_stroke_properties`, `set_node_visibility`, `set_auto_layout`, `set_selection`, `scroll_and_zoom_into_view`
- **Styles & Variables (7)**: `create_style`, `update_style`, `rename_style`, `create_variable_collection`, `create_variable`, `set_variable_values`, `bind_variable`
- **Authoring & Structure (18)**: `create_frame`, `create_text`, `create_shape`, `create_image`, `create_svg`, `boolean_operation`, `manage_pages`, `create_component`, `create_instance`, `set_instance_properties`, `swap_instance_component`, `detach_instance`, `reset_instance_overrides`, `duplicate_nodes`, `reparent_nodes`, `group_nodes`, `ungroup_node`, `delete_nodes` (confirm-gated)
- **Declarative & Batch (3)**: `validate_design`, `render_design`, `batch`
- **Search (2)**: `find_nodes` (name, type, `styleId`, `variableId`, or solid `color`), `find_text` (substring or `/regex/`, 80-char pattern cap, up to `200` results)
- **Session (5)**: `undo` (the editor undo; it is not scoped to the bridge), `redo` (not available in the plugin API; use the editor command), `get_changes` (supports `sinceSeq`/`sinceCommits` snapshots), `clear_changes`, `commit_undo`
- **Export & Analysis (4)**: `export_selection_assets` (raster + vector assets to `public/figma-assets/`, `25 MB`/asset, `100 MB` total), `save_screenshots` (batch PNG/JPG to `public/figma-screenshots/`), `get_screenshot`, `extract_design_tokens` (page typography, colors, radii, spacing, opacities, `usedStyles`, `usedVariables`; `maxNodes` up to `10,000`)

Run `tools/list` through your MCP client for full schemas.

## Architecture

```text
MCP client ──stdio──> Node server ──WebSocket (localhost:1995)──> Figma plugin ──> Figma Plugin API
                           │
                           └──HTTPS──> OpenAI-compatible provider (optional prompt box)
```

The bridge is local-first: the plugin connects to `ws://localhost:1995/ws` (or `PHOLLY_PORT`) on the same machine. Multiple MCP clients on one machine share the bridge; later starters automatically become followers that proxy to the leader.

## Security

The bridge binds to both loopback addresses (`127.0.0.1` and `::1`) and requires a bearer token for `/files`, `/config`, `/rpc`, and `/mcp`. Plugin registration uses an HMAC challenge instead of sending that token, and `ready` carries a MAC that proves the server to the plugin; until it verifies, the plugin ignores command frames. `setup` stamps the token and the bridge port into the plugin. HTTP requests with a missing or non-local `Host`, and WebSocket upgrades from non-local `Origin`s, are rejected. When more than one file is connected, tool calls must include `fileKey`. Images fetched by `create_image` may not target loopback, private, link-local, or metadata addresses (`15 MB` cap, max `5` redirects; override private host check with `PHOLLY_ALLOW_PRIVATE_IMAGE_HOSTS=1`).

See [CHANGELOG.md](../../CHANGELOG.md) and [SECURITY.md](../../SECURITY.md) for release history and security details.

## Requirements

- Node.js >= 20
- The Figma desktop app with the plugin running in the Design editor. Dev Mode is not an editor target in the manifest.
