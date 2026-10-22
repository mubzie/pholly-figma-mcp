import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const ui = readFileSync(join(here, '..', '..', 'plugin', 'src', 'ui.html'), 'utf8');

test('file-info hello keeps the message type as hello-begin', () => {
  assert.match(ui, /const \{type:_drop,\.\.\.fileInfo\}=m/);
  assert.match(ui, /beginHello\(fileInfo\.fileKey,fileInfo\)/);
  assert.doesNotMatch(ui, /\{type:'hello',\.\.\.m/);
  assert.doesNotMatch(ui, /\{type:'hello',\.\.\.fileInfo,token\}/);
});

test('registration proves the token instead of sending it', () => {
  assert.match(ui, /type:'hello-begin'/);
  assert.match(ui, /hmacSha256Hex\(token,/);
  assert.match(ui, /type:'hello',nonce:m\.nonce,serverNonce:m\.serverNonce,mac,fileKey/);
  assert.doesNotMatch(ui, /type:'hello',token/);
  assert.match(ui, /\/\*__BRIDGE_HMAC__\*\//);
});

test('the plugin does not run a method until the server proves the token', () => {
  assert.match(ui, /verifyReady/);
  assert.match(ui, /serverVerified/);
  assert.match(ui, /if\(!serverVerified\)/);
  assert.match(ui, /UNVERIFIED_BRIDGE/);
  assert.match(ui, /ready\\u0000/);
  assert.match(ui, /hello\\u0000/);
});

test('the plugin dials loopback on the stamped port', () => {
  assert.match(ui, /ws:\/\/localhost:__PHOLLY_PORT__\/ws/);
  assert.doesNotMatch(ui, /ws:\/\/localhost:1995/);
});

test('a busy file is reported instead of a successful connection', () => {
  assert.match(ui, /FILE_BUSY/);
  assert.match(ui, /another plugin window/);
});

test('the panel fills the plugin window with a fixed chat layout', () => {
  assert.doesNotMatch(ui, /class="card identity"/);
  assert.doesNotMatch(ui, /\.identity\{/);
  assert.match(ui, /\.panel\{[^}]*height:100%/);
  assert.match(ui, /\.panel\{[^}]*min-width:320px/);
  assert.match(ui, /\.transcript\{[^}]*overflow-y:auto/);
  assert.match(ui, /id="prompt"/);
  assert.match(ui, /id="send"/);
  assert.match(ui, /id="stop"/);
  assert.match(ui, /id="newChat"/);
});

test('assistant output is rendered as safe markdown', () => {
  assert.match(ui, /function renderMarkdown\(/);
  assert.match(ui, /function appendInline\(/);
  assert.match(ui, /function renderBlocks\(/);
  assert.match(ui, /renderMarkdownInto\(targetRun\.body,targetRun\.text\)/);
  assert.match(ui, /scheduleMarkdown\(run\)/);
  assert.match(ui, /container\.replaceChildren/);
  assert.match(ui, /safeHref/);
  assert.doesNotMatch(ui, /innerHTML/);
  assert.doesNotMatch(ui, /insertAdjacentHTML/);
});

test('prompts are gated by the bridge proof and assistant configuration', () => {
  assert.match(ui, /agentConfigured/);
  assert.match(ui, /function connected\(\)\{return serverVerified/);
  assert.match(ui, /promptInput\.disabled=!live\|\|!agentConfigured/);
  assert.match(ui, /sendButton\.disabled=!live\|\|!agentConfigured\|\|running/);
  assert.match(ui, /type:'prompt',id,text/);
  assert.match(ui, /type:'prompt-cancel',id:run\.id/);
  assert.match(ui, /type:'prompt-reset'/);
  assert.match(ui, /m\.type==='agent-info'/);
  assert.match(ui, /m\.type==='agent'/);
  assert.doesNotMatch(ui, /PHOLLY_LLM_API_KEY/);
  assert.doesNotMatch(ui, /Bearer/);
});
