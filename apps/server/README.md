# pholly-figma-mcp

Local-first MCP bridge for reading and editing live Figma documents. A Figma plugin and a local WebSocket server connect your MCP client to your design files without using Figma REST API requests.

`0.3.0` is a source release. npm still serves `0.2.1`, which predates the plugin-side server authentication; see the repository README before installing from npm.

## Quick start

1. Install and set up the Figma plugin:

   ```bash
   npx -y @mubizzu/pholly-figma-mcp setup
   ```

   This copies the plugin into `./pholly-figma-plugin/` and stamps it with your machine's bridge token (each machine gets its own token and plugin ID). Import its `manifest.json` in Figma via **Plugins → Development → Import plugin from manifest**, then run the plugin in the design file you want to share with your agent.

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

The plugin has a prompt box that runs an agent loop inside the bridge, so you can edit without switching to the MCP client. Configure an OpenAI-compatible provider with tool calling:

```bash
export PHOLLY_LLM_BASE_URL="https://api.openai.com/v1"
export PHOLLY_LLM_API_KEY="sk-..."
export PHOLLY_LLM_MODEL="gpt-4.1-mini"
```

Or use `$XDG_CONFIG_HOME/pholly-figma-mcp/config.json`:

```json
{
  "llm": {
    "baseUrl": "https://api.openai.com/v1",
    "apiKey": "sk-...",
    "model": "gpt-4.1-mini",
    "maxIterations": 24
  }
}
```

Environment values override the file. Loopback providers such as Ollama (`http://127.0.0.1:11434/v1`) may omit the key. The process that owns the bridge port serves the plugin, so prefer `config.json` when several MCP clients may start the server. Replies render Markdown without executing raw HTML, and links are limited to `http(s)` and `mailto`. The assistant blocks deletions, undo/redo, `list_files`, `commit_undo`, and `clear_changes`, forces `confirmDelete: false`, and does not send screenshots to the model.

## Toolset overview

- **Inspection**: `list_files`, `get_metadata`, `get_document`, `get_selection`, `get_node`, `get_design_context`, `get_styles`, `get_variable_defs`, `get_library_variables`, `inspect_selection` (design-to-code spec + screenshot), `get_path`
- **Editing**: `set_node_properties`, `set_text_content`, `set_text_properties`, `set_solid_fill`, `set_gradient_fill`, `set_effects`, `set_stroke_properties`, `set_node_visibility`, `set_auto_layout`, `set_selection`, `scroll_and_zoom_into_view`, `rename_style`
- **Authoring**: `create_frame`, `create_text`, `create_shape`, `create_image`, `render_design`, `validate_design`, `batch`, component/instance tools, variable tools, `duplicate_nodes`, `reparent_nodes`, `group_nodes`, `ungroup_node`, `delete_nodes` (confirm-gated)
- **Search**: `find_nodes`, `find_text` (substring or `/regex/`)
- **Session**: `undo` (the editor undo; it is not scoped to the bridge), `redo` (not available in the plugin API; use the editor command), `get_changes`, `clear_changes`, `commit_undo`
- **Export**: `export_selection_assets` (raster + vector assets to `public/figma-assets/`), `save_screenshots` (batch PNG/JPG to `public/figma-screenshots/`), `get_screenshot`
- **Analysis**: `extract_design_tokens` (page typography, colors, radii, spacing, opacities)

Run `tools/list` through your MCP client for full schemas.

## Architecture

```text
MCP client ──stdio──> Node server ──WebSocket (localhost:1995)──> Figma plugin ──> Figma Plugin API
```

The bridge is local-first: the plugin connects to `ws://localhost:1995/ws` on the same machine. Multiple MCP clients on one machine share the bridge; later starters automatically become followers that proxy to the leader.

## Security

The bridge binds to both loopback addresses (`127.0.0.1` and `::1`) and requires a bearer token for `/files`, `/rpc`, and `/mcp`. Plugin registration uses an HMAC challenge instead of sending that token, and `ready` carries a MAC that proves the server to the plugin; until it verifies, the plugin ignores command frames. `setup` stamps the token and the bridge port into the plugin. HTTP requests with a missing or non-local `Host`, and WebSocket upgrades from non-local `Origin`s, are rejected. When more than one file is connected, tool calls must include `fileKey`. Images fetched by `create_image` may not target loopback, private, link-local, or metadata addresses.

See the repository `CHANGELOG.md` for release history.

## Requirements

- Node.js >= 20
- The Figma desktop app with the plugin running in the Design editor. Dev Mode is not an editor target in the manifest.
