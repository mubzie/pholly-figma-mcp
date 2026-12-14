# Security Policy

The bridge is local-first and binds to `127.0.0.1` and `::1` only. The controls below are the ones the source actually implements:

- A bearer token guards `/files`, `/config`, `/rpc`, and `/mcp`. `/ping` is open and `/prove` returns a proof MAC, not the token.
- Plugin registration proves knowledge of the token with HMAC-SHA256. The raw token is not sent on the WebSocket.
- The server proves knowledge of the token back to the plugin. `ready` carries a MAC over the plugin nonce and a server nonce. Until that verifies, the plugin does not execute a `method` frame.
- Each HMAC purpose has its own domain (`prove`, `hello`, `ready`), so a `/prove` MAC cannot register a plugin. The file key `leader` is reserved.
- Host and Origin validation reject cross-site WebSocket upgrades and DNS-rebinding requests, including requests that omit `Host`.
- The registry gives a live plugin exclusive ownership of its file key.
- On Unix, the token file, `config.json`, and fallback secret files are mode `0600` inside `0700` directories (`$XDG_CONFIG_HOME/pholly-figma-mcp/` and `secrets/`). On Windows, setup and `getOrCreateToken` apply an owner-only `icacls` restriction as a best effort.
- `create_image` refuses loopback, private, link-local, and metadata addresses on every hop (max `5` redirects), with a `15 MB` cap. `PHOLLY_ALLOW_PRIVATE_IMAGE_HOSTS=1` is an explicit opt-in.
- Asset and screenshot writes must stay inside the server process working directory after symlink resolution, and never overwrite different bytes (`25 MB` per asset, `100 MB` total bundle cap for `export_selection_assets`).
- In-plugin prompts are accepted only from the socket that registered and still owns the file key (capped at `8,000` characters per prompt and up to `200` selected node IDs). One prompt runs per file, and a disconnect aborts it.
- The LLM key lives in the bridge environment, OS keychain (`keychain:...`), `0600` secret file under `secrets/` (`file:...`), or `config.json` (mode `0600`), never in the plugin bundle. The bridge calls the provider directly.
- The in-plugin assistant cannot call `delete_nodes`, `undo`, `redo`, `list_files`, `commit_undo`, `clear_changes`, `export_selection_assets`, `save_screenshots`, or `create_image`. `render_design` and nested `batch` operations are forced to `confirmDelete: false`.
- Prompts and tool results used by the in-plugin assistant are sent to the configured LLM provider. This is separate from the MCP client path.
- Assistant replies are rendered from DOM nodes, not HTML. Raw HTML in model output stays text, and links are limited to `http(s)` and `mailto`.

A process that binds the bridge port before the real server still receives the plugin connection while it holds the port. It does not learn the token, it cannot answer the `ready` MAC, and a follower will not send the token to it.

## Reporting a vulnerability

Use GitHub's private vulnerability reporting: open the repository's **Security** tab and choose **Report a vulnerability**. Do not open a public issue for a live exploit. The bridge can write to any Figma document connected through the plugin, so details should be shared privately until a fix is available.

Include the version, the platform, the exact tool or endpoint, and a minimal reproduction. If the issue requires Figma, say so; the maintainer may need to run it in a design file.
