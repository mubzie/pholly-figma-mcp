import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const pluginSrc = join(here, '..', '..', 'plugin', 'src');
const html = readFileSync(join(pluginSrc, 'ui.html'), 'utf8');
const css = readFileSync(join(pluginSrc, 'ui.css'), 'utf8');
const markdown = readFileSync(join(pluginSrc, 'ui-markdown.js'), 'utf8');
const app = readFileSync(join(pluginSrc, 'ui-app.js'), 'utf8');
const fixtures = readFileSync(join(pluginSrc, 'ui-fixtures.js'), 'utf8');
const connect = readFileSync(join(pluginSrc, 'ui-connect.js'), 'utf8');
const ui = [html, css, markdown, app, fixtures, connect].join('\n');
const pluginCode = readFileSync(join(pluginSrc, 'code.ts'), 'utf8');
const build = readFileSync(join(here, '..', '..', 'plugin', 'build.mjs'), 'utf8');

test('file-info hello keeps the message type as hello-begin', () => {
  assert.match(app, /const \{type:_drop,\.\.\.fileInfo\}=message/);
  assert.match(app, /beginHello\(fileInfo\.fileKey,fileInfo\)/);
  assert.doesNotMatch(connect, /\{type:'hello',\.\.\.message/);
  assert.doesNotMatch(app, /\{type:'hello',\.\.\.fileInfo,token\}/);
});

test('registration proves the token instead of sending it', () => {
  assert.match(connect, /type:'hello-begin'/);
  assert.match(connect, /hmacSha256Hex\(token,/);
  assert.match(connect, /type:'hello',nonce:message\.nonce,serverNonce:message\.serverNonce,mac,fileKey/);
  assert.doesNotMatch(connect, /type:'hello',token/);
  assert.match(html, /\/\*__BRIDGE_HMAC__\*\//);
});

test('the plugin does not run a method until the server proves the token', () => {
  assert.match(connect, /verifyReady/);
  assert.match(connect, /serverVerified/);
  assert.match(connect, /if\(!serverVerified\)/);
  assert.match(connect, /UNVERIFIED_BRIDGE/);
  assert.match(connect, /ready\\u0000/);
  assert.match(connect, /hello\\u0000/);
});

test('the plugin dials loopback on the stamped port', () => {
  assert.match(app, /ws:\/\/localhost:__PHOLLY_PORT__\/ws/);
  assert.doesNotMatch(app, /ws:\/\/localhost:1995/);
});

test('a busy file is reported instead of a successful connection', () => {
  assert.match(connect, /FILE_BUSY/);
  assert.match(app, /another plugin window/);
});

test('the panel fills the plugin window with a fixed chat layout', () => {
  assert.doesNotMatch(ui, /class="card identity"/);
  assert.doesNotMatch(css, /\.identity\{/);
  assert.match(css, /\.app\{[^}]*height:100%/);
  assert.match(css, /\.app\{[^}]*min-width:360px/);
  assert.match(css, /\.transcript\{[^}]*overflow-y:auto/);
  assert.match(app, /promptInput\.id='prompt'/);
  assert.match(app, /sendButton\.id='send'/);
  assert.match(app, /stopButton\.id='stop'/);
  assert.match(html, /id="newChatButton"/);
});

test('the plugin opens at the redesigned 480x820 size and supports closing', () => {
  assert.match(pluginCode, /figma\.showUI\(uiHtml, \{width: 480, height: 820\}\)/);
  assert.match(pluginCode, /if \(msg\.type === 'close'\) \{ figma\.closePlugin\(\); return; \}/);
  assert.match(pluginCode, /Math\.max\(360, Math\.min\(1200, width\)\)/);
  assert.match(pluginCode, /Math\.max\(480, Math\.min\(1200, height\)\)/);
});

test('the build assembles the split UI sources in dependency order', () => {
  assert.match(build, /ui\.css/);
  assert.match(build, /ui-markdown\.js/);
  assert.match(build, /ui-app\.js/);
  assert.match(build, /ui-fixtures\.js/);
  assert.match(build, /ui-connect\.js/);
});

test('settings is full screen and only exposes truthful controls', () => {
  assert.match(css, /\.app\[data-screen="settings"\] \.topbar,\.app\[data-screen="settings"\] \.context-row\{display:none\}/);
  assert.match(html, /id="settingsView"/);
  assert.match(html, /id="settingsStatusPill"/);
  assert.match(html, /id="portInput"/);
  assert.match(html, /id="apiKeyInput"/);
  assert.match(html, /id="modelSelect"/);
  assert.match(html, /id="confirmSwitch"/);
  assert.match(html, /id="selectSwitch"/);
  assert.match(html, /id="expandSwitch"/);
  assert.match(html, /id="themeLight"/);
  assert.match(app, /function openSettings\(/);
});

test('assistant output is rendered as safe markdown', () => {
  assert.match(markdown, /function renderMarkdown\(/);
  assert.match(markdown, /function appendInline\(/);
  assert.match(markdown, /function renderBlocks\(/);
  assert.match(markdown, /safeHref/);
  assert.match(markdown, /container\.replaceChildren/);
  assert.match(app, /renderMarkdownInto\(targetRun\.body,targetRun\.text\)/);
  assert.match(app, /scheduleMarkdown\(run\)/);
  assert.doesNotMatch(ui, /innerHTML/);
  assert.doesNotMatch(ui, /insertAdjacentHTML/);
});

test('prompts are gated by the bridge proof and assistant configuration', () => {
  assert.match(app, /agentConfigured/);
  assert.match(connect, /function connected\(\)\{return serverVerified/);
  assert.match(app, /promptInput\.disabled=!live\|\|!agentConfigured/);
  assert.match(app, /sendButton\.disabled=!live\|\|!agentConfigured\|\|running/);
  assert.match(app, /type:'prompt',id,text/);
  assert.match(app, /type:'prompt-cancel',id:run\.id/);
  assert.match(app, /type:'prompt-reset'/);
  assert.match(connect, /message\.type==='agent-info'/);
  assert.match(connect, /message\.type==='agent'/);
  assert.doesNotMatch(ui, /PHOLLY_LLM_API_KEY/);
  assert.doesNotMatch(ui, /Bearer/);
});

test('selections are attached as structured prompt context', () => {
  assert.match(pluginCode, /nodeIds: selection\.slice\(0, maxSelectionIds\)\.map\(node => node\.id\)/);
  assert.match(pluginCode, /truncated: selection\.length > maxSelectionIds/);
  assert.match(pluginCode, /pageId: figma\.currentPage\.id/);
  assert.match(pluginCode, /figma\.on\('currentpagechange'/);
  assert.match(app, /let attachedSelection=null/);
  assert.match(app, /useSelectionButton\.disabled=!live\|\|selectionCount<1/);
  assert.match(app, /attachLabel\(attachedSelection\)/);
  assert.match(app, /selectionLabel\(selection\)/);
  assert.match(app, /type:'prompt',id,text,\.\.\.\(selection\?\{selection\}:\{\}\)/);
  assert.match(app, /runRef\.selection/);
  assert.match(app, /attachedSelectionMatches\(\)/);
  assert.match(app, /selection-attachment-refresh/);
  assert.match(app, /applySelection\(message\.count,message\.nodeIds,message\.truncated,message\.pageId,message\.pageName\)/);
  assert.match(css, /\.selection-attachment\{/);
  assert.match(css, /\.selection-attachment\.is-stale\{/);
  assert.match(css, /\.user-selection-tag\{/);
});

test('finished runs follow the expand preference without hiding a running card', () => {
  assert.match(app, /card\.open=runRef\.status==='running'\?true:preferences\.expandSteps/);
  assert.match(app, /function applyExpandPreference\(/);
  assert.match(app, /if\(run&&card===run\.card\)continue/);
  assert.match(app, /savePreferences\(\);\s*applyExpandPreference\(\)/);
  assert.match(html, /Expand finished runs with their tool steps/);
});

test('queued follow-ups survive reconnects and failed runs stay honest', () => {
  assert.match(app, /function scheduleQueue\(/);
  assert.match(app, /queueTimer=setTimeout/);
  assert.match(app, /if\(!finished\.pending\)void loadChanges\(finished\)/);
  assert.match(app, /target\.changesResetFailed=true/);
  assert.match(app, /if\(queued\)queue\.unshift/);
  assert.match(app, /try\{ws\?\.close\(\);\}catch\{\}/);
  assert.match(connect, /scheduleQueue\(\)/);
  assert.match(app, /runRef\.epoch!==chatEpoch/);
  assert.match(app, /runRef\.seq===runSeq/);
});

test('real run changes drive undo, select, and the result card', () => {
  assert.match(app, /callPlugin\('clear_changes',\{\},5000\)/);
  assert.match(app, /callPlugin\('get_changes'\)/);
  assert.match(app, /callPlugin\('undo'\)/);
  assert.match(app, /callPlugin\('set_selection',\{nodeIds:changes\.nodes\.map\(node=>node\.id\)\}\)/);
  assert.match(app, /renderResultCard\(runRef,changes\)/);
  assert.match(app, /step\.name==='rename_style'/);
  assert.match(app, /result-warning/);
});

test('copy is available for user and agent messages without feedback thumbs', () => {
  assert.match(app, /bindCopyButton\(userCopy,\(\)=>prompt,'Copy message'\)/);
  assert.match(app, /bindCopyButton\(copy,\(\)=>runRef\.body\.innerText,'Copy response'\)/);
  assert.match(app, /async function writeClipboard\(/);
  assert.match(app, /navigator\.clipboard\?\.writeText/);
  assert.match(app, /document\.execCommand\('copy'\)/);
  assert.match(app, /row\.append\(copy,retry\)/);
  assert.doesNotMatch(app, /thumb-up|thumb-down/);
  assert.doesNotMatch(app, /Helpful|Not helpful/);
});

test('fixtures stay behind the development-only query flag', () => {
  assert.match(app, /const fixtureMode=new URLSearchParams\(location\.search\)\.has\('fixture'\)/);
  assert.match(connect, /fixtureMode/);
  assert.match(connect, /if\(!fixtureMode\)connect\(\)/);
  assert.match(fixtures, /if\(!fixtureMode\|\|!fixture\)return/);
});
