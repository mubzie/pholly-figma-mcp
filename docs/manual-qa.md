# Manual QA — 0.4.0 live Figma matrix

This is a **manual** checklist. Nothing here runs in CI; `npm test` and `npm run test:ui` cover the automated surface. Expected results are read from the 0.4.0 code (`apps/server/src/tools.ts` for the tool surface, `apps/plugin/src/code.ts` for plugin behaviour). A row whose expected result begins with **Record** is there to capture Figma's actual response — do not treat it as a code assertion.

- Server package is 0.4.0; the bundled Figma plugin keeps the 0.3.0 package version. `tools/list` must return **62** tools.
- Use a disposable, saved (cloud) Figma file. Do not publish, share, or run these rows against a file you care about.
- The plugin dials `ws://localhost:1995/ws` by default; `PHOLLY_PORT` changes the port and `npm run setup` must be re-run so the stamped plugin follows it.
- Precondition: `npm ci`, `npm run build`, `npm run setup`. Then in Figma: **Plugins → Development → Import plugin from manifest…** and pick `pholly-figma-plugin/manifest.json` (the stamped copy, never `apps/plugin/dist`).
- Mark the Result cell ✅ (matches), ❌ (fails), or ⚠️ (behaves differently — write the actual result). A row passes only if the whole expected sentence holds.

## Install and identity

| # | Do this | Expected (from code) | Result |
|---|---|---|---|
| 1 | Import the stamped manifest (`pholly-figma-plugin/manifest.json`). | Figma accepts it, or shows a specific warning. Record any warning naming `documentAccess`, `enablePrivatePluginApi`, `teamlibrary`, or `networkAccess`. | ☐ |
| 2 | Run the plugin in a saved cloud design file, then call `list_files`. | Status becomes Connected; `list_files` returns one entry. Record whether `fileKey` equals the key in the file URL. | ☐ |
| 3 | Close the plugin and run it again. | Same `fileKey`; not a fresh `local-…` key. The plugin persists its fallback key in plugin data. | ☐ |
| 4 | Change `PHOLLY_TOKEN`, restart the bridge with it, run `npm run setup` again, keep the old development plugin entry and run it. | The new manifest `id` ends with a new 8-hex token suffix, so Figma treats it as a different plugin. The old entry cannot connect — record whether the chip says `Bridge rejected this token`, `Disconnected`, or something else, and that it retries. Delete the old entry, import the new manifest → Connected. | ☐ |
| 5 | Repeat row 2 on Figma web, if the desktop import worked. | Record whether `networkAccess` blocks `ws://localhost:1995` and what the plugin shows. | ☐ |

## Connection and file ownership

| # | Do this | Expected (from code) | Result |
|---|---|---|---|
| 6 | Stop the bridge server, then run the plugin. | `Bridge unavailable` and/or `Disconnected`, retrying about every 1.5 s. It must never show Connected. | ☐ |
| 7 | Start the server and leave the plugin retrying. | Connects without a re-import or page reload. | ☐ |
| 8 | Open the same file in a second Figma window and run the plugin there. | The server rejects the second registration with `FILE_BUSY`; plugin status becomes `File busy` and the composer is disabled. `list_files` still lists one file. | ☐ |
| 9 | Close the first plugin window and let the second window retry (about 1.5 s; a silently dropped socket is caught by the 15 s ping). | The second window takes the file and becomes Connected without being re-run. | ☐ |
| 10 | Open two different files, both running the plugin. Call `get_metadata` with no `fileKey`. | Error `AMBIGUOUS_FILE` telling the caller to pass a key from `list_files`. `list_files` shows two entries; a call with each key returns that file's name and current page. | ☐ |
| 11 | With the plugin connected, open Settings and press Reconnect. | The previous socket is closed before the new one dials; status goes `Reconnecting…` then Connected. Record any `FILE_BUSY` left behind on the same file. | ☐ |

## Text and fonts (regression)

| # | Do this | Expected (from code) | Result |
|---|---|---|---|
| 12 | One text node, Inter Regular, `Hello`; `set_text_content` to `Hello 2`. | Characters change; one editor Undo reverts the call (the call commits one undo step). | ☐ |
| 13 | Same node; `set_text_properties` with `properties.color: "#ff0000"` only. | Fill turns red — the code applies `color` as a single solid fill. Record whether the text style survives. | ☐ |
| 14 | A text node with two font families. `set_text_content "x"`, then a bounds-only `set_text_properties`. | Both succeed: mixed fonts are loaded per range rather than cast to one font. Record any Figma font error. | ☐ |
| 15 | A text node whose font is not installed; `set_text_content`. | Error before the text is replaced. Record whether an empty text node is left behind. | ☐ |
| 16 | One word bold in a text node; `inspect_selection`. | `segments` lists both styles; the node-level `fontName` may read `MIXED`. Record the segment shape. | ☐ |

## Components, styles and variables

| # | Do this | Expected (from code) | Result |
|---|---|---|---|
| 17 | `create_component` on a frame, then `create_instance`. | The instance appears under the current page unless `parentId` points elsewhere; with no `parentId` and no x/y it sits just to the right of its component; both return serialized nodes. | ☐ |
| 18 | Pass a component-set id to `create_instance`. | Error `Node is not a component`. | ☐ |
| 19 | `set_instance_properties` with a real variant key, then a wrong key. | The real key changes; the wrong key errors — record the message. Then `reset_instance_overrides`; expected overrides clear back to the main component. | ☐ |
| 20 | `detach_instance`, then `render_design` reconcile using the old key. | Record whether the detached node still has `pholly-key`, and whether reconcile updates it or errors. | ☐ |
| 21 | `create_style` PAINT with `color:"#3366ff"`, TEXT with `fontFamily`/`fontSize`, EFFECT with `effects`; then one with `type:"GRID"`. | The three styles appear in `get_styles`; GRID errors `create_style supports type PAINT, TEXT, or EFFECT`. | ☐ |
| 22 | `update_style` by `styleId` to a new color; then pass `name` only as the selector, with no `newName`. | The color updates. The style is **not** renamed on the selector name (0.4.0 fix); renaming requires `newName`. Record whether a rename happens. | ☐ |
| 23 | `rename_style` by `styleId` to `QA/Folder name`; then a second time by the unique current `name`. | Name changes and layers keep the style link; a missing or duplicate name errors (record the message). | ☐ |
| 24 | `get_styles` with `type:"PAINT"` and `query:"/^qa/"`. | Only local paint styles whose names match; record what truncation looks like with many styles. | ☐ |
| 25 | `get_components` on the current page, then `allPages:true`, then with `query`. | Only local COMPONENT and COMPONENT_SET nodes; current page by default; `limit` caps the list (default 50). | ☐ |
| 26 | `create_variable_collection "QA"`; then `create_variable` COLOR in it from `"#3366ff"`, then from `{r:0.2,g:0.4,b:1,a:1}`. | Both accepted and normalized to the same RGBA value; record what the Figma variables panel shows. | ☐ |
| 27 | `set_variable_values` for two modes (use mode ids from row 26), then `get_variable_defs`. | Each mode keeps its own value and `valuesByMode` matches what was set. | ☐ |
| 28 | On a node with two solid fills, `bind_variable` `field:"fills"`, `paintIndex:1`. | Only the second paint is bound; index 0 is unchanged; a non-SOLID paint errors (record the message). Unbind with `variableId:null`, then again with `unbind:true`. | ☐ |
| 29 | `bind_variable` `field:"fontSize"`, `start:0`, `end:5` on longer text. | Only the first five characters are bound; the rest keeps its size. `inspect_selection` segments show the range. Then `set_text_properties` with `unbindVariables:true` clears text variable bindings. | ☐ |
| 30 | `get_library_variables` with a team library enabled: no filter, then `collection`, `query`, `resolvedType`, `limit`. | Entries are `{collection, libraryName, name, key, resolvedType}`. `bind_variable` accepts a returned `key`; `get_variable_defs` still lists local variables only. Record the message if no team library is enabled. | ☐ |

## Authoring, layout and assets

| # | Do this | Expected (from code) | Result |
|---|---|---|---|
| 31 | `create_svg` with a small inline `<svg>` under a frame and `properties:{name:"qa-svg"}`. | Native vector/frame layers under that parent with the name applied; empty or unusable SVG errors before any edit. | ☐ |
| 32 | `boolean_operation` UNION on two overlapping shapes; then SUBTRACT, INTERSECT, EXCLUDE. | One BOOLEAN_OPERATION node per request. Fewer than 2 ids errors `boolean_operation requires at least 2 nodeIds`. Record the resulting geometry. | ☐ |
| 33 | `manage_pages`: list; create with `switchTo:true`; create without it; switch; rename (`pageId` + `newName`). | `list` returns the current page and all pages; create without `switchTo` leaves the current page unchanged; switch changes `get_metadata`'s current page; rename returns `previousName`/`name`; unknown page id errors. | ☐ |
| 34 | `set_gradient_fill` with 2 stops and a 2×3 transform; then `target:"stroke"`; then one stop; then a bad transform. | The code writes one paint whose `type` is the bare family name (`LINEAR`, `RADIAL`, `ANGULAR`, `DIAMOND`) with the supplied stops and transform; `target:"stroke"` writes `strokes`; one stop or a bad transform errors before an edit. **Record whether Figma accepts the paint and what type it stores.** | ☐ |
| 35 | `set_effects` with `DROP_SHADOW` + `LAYER_BLUR`, read `get_node`, then pass `effects:[]`. | Both effects appear; the empty array clears all effects; an unknown type errors `Each effect needs a valid type`. | ☐ |
| 36 | `set_stroke_properties` with weight, `INSIDE`, a dash pattern, round cap and join. | Values appear in `get_node`; a negative weight or unknown enum value errors before an edit. | ☐ |
| 37 | `set_node_visibility` hide, then show. | Each call returns `previous` and the new `visible`; one Undo reverts the call. | ☐ |
| 38 | `find_nodes` by `styleId`, then `variableId`, then a solid `color` (pass `query:""`); `find_text` with `"/qa/"`. | Only matching nodes on the current page. No filters errors `Provide query, type, styleId, variableId, or color`; a catastrophic `/regex/` errors (record the message). | ☐ |
| 39 | `extract_design_tokens` on a populated page with `maxNodes:500`, then with `includeDetails:true`. | Summary counts plus `usedStyles`/`usedVariables` for what is applied on the page; details adds the definitions. | ☐ |
| 40 | `create_image` with a public https PNG. | A rectangle with an image fill; one Undo removes it. | ☐ |
| 41 | `create_image` with `http://127.0.0.1/`. | The bridge refuses before the plugin runs: `Image host is a private address`; nothing is created. | ☐ |
| 42 | `export_selection_assets` on a frame with a photo and a small vector (note the server cwd). Run it again. | Files land under `public/figma-assets` relative to the server cwd. The second run reuses the same path for identical bytes (sha256 dedupe); a changed asset gets a `-2` name instead of overwriting. Record the cwd. | ☐ |
| 43 | `save_screenshots` with two node ids, one invalid. | Valid nodes produce files under `public/figma-screenshots` (`writtenScreenshots`); the invalid id appears in `failures`. Record the paths. | ☐ |
| 44 | `set_auto_layout` with `mode:"VERTICAL"` and `itemSpacing`, then `direction:"HORIZONTAL"` and `gap`. | Both naming pairs apply; a node without auto-layout support errors. | ☐ |
| 45 | Lock a node, then `set_node_properties` with a new `name`. | Record whether Figma throws or the plugin writes through the lock. | ☐ |
| 46 | A node on another page: `get_node`, `get_path`, `set_selection`. | Record whether `getNodeById` finds it and whether selection can cross pages; `get_path` starts at the node's page, which may not be the current page. | ☐ |

## Declarative trees, deletion and batch

| # | Do this | Expected (from code) | Result |
|---|---|---|---|
| 47 | `render_design` append a keyed frame with children `a` and `b`; reconcile with only `a` and `confirmDelete:true`. | `b` is deleted because it is keyed and absent from a supplied `children` array; an unkeyed sibling remains. | ☐ |
| 48 | Reconcile the same tree with `children` omitted. | Nothing extra is deleted; no `children` array means no deletion sweep at that level. | ☐ |
| 49 | Reconcile with `b` omitted from `children` but `confirmDelete` unset. | Error saying reconcile would delete 1 keyed node; nothing is deleted. Repeat with `confirmDelete:true` and `b` is removed. | ☐ |
| 50 | Change a key's layer type (for example rectangle to frame) and reconcile. | Error `Reconcile key "<key>" is RECTANGLE but the tree asks for FRAME…` instead of silently keeping the old node. | ☐ |
| 51 | `render_design` with `commitUndo:false`, then editor Undo. | Nodes remain; Undo does not treat that render as its own step. | ☐ |
| 52 | `delete_nodes` with `confirm:true` and one existing plus one missing id; then `confirm:"true"` (string). | First call returns `{deleted:[existing], missing:[missing]}` with no error. Second errors `Deletion requires confirm=true` and deletes nothing. | ☐ |
| 53 | `delete_nodes` with a PAGE id and `confirm:true`. | Error `Refusing to delete PAGE node…`; the page remains. | ☐ |
| 54 | `batch` of two `set_text_content` calls with the second id invalid, `continueOnError` unset. | The first text changes, then the tool errors. Record whether one editor Undo reverts the partial edit. | ☐ |
| 55 | The same `batch` with `continueOnError:true`. | Per-operation results: `{ok:true, method, result}` then `{ok:false, method, error}`. The first edit is applied and the tool itself returns normally. | ☐ |
| 56 | `batch` containing `undo` or `delete_nodes` as the first operation. | Rejected with `Method undo is not allowed inside batch` (record the exact text). Record whether a safe operation placed before the blocked one has already applied. | ☐ |

## Undo, redo and the change journal

| # | Do this | Expected (from code) | Result |
|---|---|---|---|
| 57 | Nudge a node by hand, then call `undo`. | Record what is undone. `undo` calls Figma's editor undo, so expect the latest editor action (the nudge), not necessarily a bridge edit. | ☐ |
| 58 | Call `redo`. | Error `Figma's plugin API has no redo. Use the editor's Redo command.` | ☐ |
| 59 | After two bridge edits, call `get_changes`. | Returns `{total, nodes, commitCount, seq}`. `nodes` covers edits from this plugin window only; `commitCount` is the number of undo stops recorded. | ☐ |
| 60 | After one more edit, call `get_changes` with the `seq` and `commitCount` from row 59 as `sinceSeq`/`sinceCommits`. | Only the new edit is returned and `commitCount` is the delta. Unknown arguments pass the MCP validator, so this also works through `tools/call`. | ☐ |
| 61 | `clear_changes`, then `get_changes`. | Empty list, `seq: 0`, `commitCount: 0` — the journal resets its session list, commit counter and sequence. | ☐ |
| 62 | `render_design` with `commitUndo:false`, then `commit_undo`, then editor Undo. | `commit_undo` returns `{committed:true}` and that render becomes one undo step. | ☐ |

## In-plugin assistant

| # | Do this | Expected (from code) | Result |
|---|---|---|---|
| 63 | Run `node apps/server/dist/index.js config init` (or `pholly-figma-mcp config init`), pick a preset, set a model and key. | Writes config; `config path` prints it; `doctor` reports valid JSON and 0600 permissions. Record the path. Restart the bridge or edit the file and check `agent-info` in the plugin. | ☐ |
| 64 | Ask the assistant to rename the selected frame. | Reply streams; tool steps show; Markdown renders headings, lists, tables, fenced code and links. Raw HTML stays text and only `http(s)`/`mailto` links are clickable. | ☐ |
| 65 | Start a long prompt and press Stop. | `prompt-cancel` is sent; the run ends `Stopped`; partial text stays; the composer returns. No wedged running state or stuck Stop button. | ☐ |
| 66 | While a prompt runs, press New chat. | The run is cancelled, transcript and queue clear, `prompt-reset` is sent, empty state is shown. | ☐ |
| 67 | While a prompt runs, type a follow-up and send it. | Placeholder says `Queue a follow-up…`; the message is queued and runs after the current one; the status announces the queue. | ☐ |
| 68 | Edit `config.json` (change the model) while the plugin is open; wait about 2 s. | `agent-info` updates the model chip without a reconnect; the next prompt uses the new model; the in-flight prompt keeps the config captured at its start. | ☐ |
| 69 | Ask the assistant to `delete_nodes`, `undo`, or `list_files`. | These are blocked for the model together with `redo`, `commit_undo`, `clear_changes`, `export_selection_assets`, `save_screenshots` and `create_image`; nothing is edited. Nested `batch` of the same is rejected, and `render_design`/`batch` force `confirmDelete:false`. Record the refusal text. | ☐ |
| 70 | Ask the assistant to "describe the selected frame from its screenshot". | No image is sent to the provider: `inspect_selection` runs with `includeScreenshot:false` and image blocks become `[image omitted: vision disabled]`. Record whether a local proxy/Ollama log shows any image part. | ☐ |

## WSL and port

| # | Do this | Expected (from code) | Result |
|---|---|---|---|
| 71 | Start the bridge inside WSL, then from Windows run `Invoke-RestMethod http://127.0.0.1:1995/ping`. | Record whether Windows reaches WSL. A reachable bridge returns `{ok:true, files, port}`. | ☐ |
| 72 | Run Windows Figma against a server that is only inside WSL. | Record Connected or Bridge unavailable. If unavailable, the README needs a forwarding step — do not change the default port to paper over it. | ☐ |
| 73 | Set `PHOLLY_PORT=1996` and restart. | The previously stamped plugin still dials 1995 → `Bridge unavailable`. Re-run `npm run setup` (which stamps the port) and re-import → Connected. Record any `networkAccess` error. | ☐ |

## MCP clients

For each client record: config path, whether `initialize` succeeds, the protocol version the client sent, whether `tools/list` shows **62** tools, one read (`list_files` or `get_metadata`), and one write on the disposable file.

| Client | Config to try | Record |
|---|---|---|
| Claude Code / Desktop | `node` plus `apps/server/dist/index.js` | ☐ |
| Cursor | MCP settings JSON | ☐ |
| Codex | TOML, not only the README JSON | ☐ |
| OpenCode | `type: local` command array, as in `apps/server/README.md` | ☐ |
| VS Code | Copilot MCP config | ☐ |
| Gemini CLI | its MCP config | ☐ |
| Warp | its MCP config | ☐ |

If a client disconnects after `initialize`, record the protocol version it required before changing the server off `2024-11-05`.

## How to record a failure

- Row number, tool name, exact arguments (redact `fileKey` and token values), and the Result cell.
- Plugin status text and the full error. Open the plugin console (Plugins → Development → Open console) and copy the stack.
- Whether a partial edit remained, and whether one editor Undo removed it.
- Environment: Figma desktop/web, plan, OS, server OS (WSL/Windows), `PHOLLY_PORT`.
- Do not retry writes on a shared file; reproduce on a fresh disposable copy.
