import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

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
const pluginManifest = JSON.parse(readFileSync(join(here, '..', '..', 'plugin', 'manifest.json'), 'utf8')) as { permissions?: string[] };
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

test('the plugin opens at the compact 360x575 size and supports closing', () => {
  assert.match(pluginCode, /figma\.showUI\(uiHtml, \{width: 360, height: 575, themeColors: true\}\)/);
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
  assert.match(css, /\.app\[data-screen="settings"\] \.topbar\{display:none\}/);
  assert.match(html, /id="settingsView"/);
  assert.match(html, /id="settingsStatusPill"/);
  assert.match(html, /id="portInput"/);
  assert.match(html, /id="apiKeyInput"/);
  assert.match(html, /id="modelSelect"/);
  assert.match(html, /id="confirmSwitch"/);
  assert.doesNotMatch(html, /Ask before changing styles or layers/);
  assert.match(html, /Confirmation is not available from this bridge yet/);
  assert.match(app, /confirmSwitch\.setAttribute\('aria-checked','false'\)/);
  assert.match(html, /id="selectSwitch"/);
  assert.match(html, /id="expandSwitch"/);
  assert.match(html, /id="themeLight"/);
  assert.match(html, /id="themeDark"/);
  assert.match(html, /id="themeSystem"/);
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

test('UI-004: assistant text is bounded and error message is always shown', () => {
  const match = app.match(/MAX_ASSISTANT_TEXT_CHARS\s*=\s*(\d+)/);
  assert.ok(match, 'UI script must define MAX_ASSISTANT_TEXT_CHARS');
  const limit = Number(match[1]);
  assert.ok(limit >= 100_000 && limit <= 1_000_000, 'Limit should be a few hundred KB');
  assert.match(app, /Output truncated: assistant response limit reached/);
  assert.match(app, /event\.text===TRUNCATION_NOTE/);
  assert.match(app, /run\.text\+=`\\n\\n\*\*Error:\*\* \$\{run\.error\}`/);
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
  assert.doesNotMatch(app, /callPlugin\('clear_changes'/);
  assert.match(app, /callPlugin\('snapshot_changes',\{\},5000\)/);
  assert.match(app, /callPlugin\('get_changes'/);
  assert.match(app, /commitCount/);
  assert.match(app, /for\s*\([^)]*commitCount[^)]*\)\s*\{[^}]*callPlugin\('undo'\)/);
  assert.match(app, /changesResetFailed\?0/);
  assert.match(app, /undo\.title='Change history is unreliable for this run'/);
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

test('REL-001: UI version and changelog window size match server package and code', () => {
  const serverPkg = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8'));
  const bundledHtml = readFileSync(join(here, '..', 'plugin', 'ui.html'), 'utf8');
  const changelog = readFileSync(join(here, '..', '..', '..', 'CHANGELOG.md'), 'utf8');

  // UI displays the server package version (0.4.0)
  assert.match(bundledHtml, new RegExp(`Local design bridge · v${serverPkg.version}`));
  assert.match(app, /const version='__PHOLLY_VERSION__'\.startsWith\('__'\)\?'0\.4\.0':'__PHOLLY_VERSION__'/);

  // Changelog size matches the code size 360×575
  assert.match(changelog, /plugin window opens at 360×575/);
});

test('post-run chat suggestions are removed while empty-state suggestions remain', () => {
  assert.doesNotMatch(ui, /chatSuggestions|chat-suggestions|SUCCESS_SUGGESTIONS|FAILED_SUGGESTIONS|applyChatSuggestions/);
  assert.match(html, /id="emptySuggestions"/);
  assert.match(app, /EMPTY_SUGGESTIONS/);
});

test('TEST-002: markdown renderer safely escapes HTML, rejects javascript: links, and allows https: links', () => {
  const code = readFileSync(join(pluginSrc, 'ui-markdown.js'), 'utf8');

  class MockNode {
    nodeType: number;
    _text: string;
    children: MockNode[];
    style: Record<string, string>;
    constructor(nodeType: number, text = '') {
      this.nodeType = nodeType;
      this._text = text;
      this.children = [];
      this.style = {};
    }
    get textContent(): string {
      if (this.nodeType === 3) return this._text;
      return this.children.map(c => c.textContent).join('');
    }
    set textContent(val: string) {
      this._text = String(val);
      this.children = [];
    }
    appendChild(child: MockNode) {
      this.children.push(child);
      return child;
    }
    replaceChildren(...children: MockNode[]) {
      this.children = children;
    }
  }

  class MockElement extends MockNode {
    tagName: string;
    attributes: Record<string, string>;
    constructor(tag: string) {
      super(1);
      this.tagName = tag.toUpperCase();
      this.attributes = {};
    }
    setAttribute(k: string, v: string) { this.attributes[k] = v; }
    getAttribute(k: string) { return this.attributes[k]; }
    set href(val: string) { this.attributes['href'] = val; }
    get href(): string { return this.attributes['href']; }
    set target(val: string) { this.attributes['target'] = val; }
    get target(): string { return this.attributes['target']; }
    set rel(val: string) { this.attributes['rel'] = val; }
    get rel(): string { return this.attributes['rel']; }
  }

  const mockDoc = {
    createElement(tag: string) { return new MockElement(tag); },
    createTextNode(text: string) { return new MockNode(3, text); }
  };

  const context: Record<string, any> = {
    document: mockDoc,
    URL: globalThis.URL
  };

  const script = new vm.Script(code + '\n; globalThis.__renderMarkdown = renderMarkdown;\n; globalThis.__safeHref = safeHref;');
  vm.createContext(context);
  script.runInContext(context);

  const payload = 'Here is a <script>alert(1)</script> and a [bad link](javascript:alert(1)) and a [good link](https://example.com/ok)';
  const root = context.__renderMarkdown(payload);

  function findElementsByTag(node: MockNode, tag: string): MockElement[] {
    const results: MockElement[] = [];
    if (node instanceof MockElement && node.tagName === tag.toUpperCase()) {
      results.push(node);
    }
    for (const child of node.children) {
      results.push(...findElementsByTag(child, tag));
    }
    return results;
  }

  // 1. Script tag is never created as a DOM element
  const scriptTags = findElementsByTag(root, 'script');
  assert.equal(scriptTags.length, 0, '<script> must never be rendered as a script element');

  // 2. The script string is present as plain text content
  assert.ok(root.textContent.includes('<script>alert(1)</script>'), 'script tag must remain plain text');

  // 3. Anchors do not contain javascript: URLs
  const anchors = findElementsByTag(root, 'a');
  assert.equal(anchors.length, 1, 'Only safe links should become anchors');
  assert.equal(anchors[0].href, 'https://example.com/ok');
  assert.equal(anchors[0].target, '_blank');
  assert.equal(anchors[0].rel, 'noreferrer noopener');

  // 4. safeHref unit checks
  assert.equal(context.__safeHref('javascript:alert(1)'), null);
  assert.equal(context.__safeHref('https://example.com/ok'), 'https://example.com/ok');
  assert.equal(context.__safeHref('mailto:user@example.com'), 'mailto:user@example.com');
  assert.equal(context.__safeHref('data:text/html,<script>'), null);
});

test('plugin manifest and bridge expose team library variable discovery', () => {
  assert.ok(Array.isArray(pluginManifest.permissions) && pluginManifest.permissions.includes('teamlibrary'));
  assert.match(pluginCode, /figma\.teamLibrary\.getAvailableLibraryVariableCollectionsAsync/);
  assert.match(pluginCode, /figma\.teamLibrary\.getVariablesInLibraryCollectionAsync/);
  assert.match(pluginCode, /case 'get_library_variables':/);
  assert.match(app, /case 'get_library_variables':return 'Read library variables'/);
});
