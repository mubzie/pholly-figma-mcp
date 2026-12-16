import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const port = 21997;
const llmPort = 21998;
const token = 'agent-integration-token';
const serverEntry = join(dirname(fileURLToPath(import.meta.url)), 'index.js');

function macFor(domain: 'hello' | 'ready', nonce: string, label: string): string {
  return createHmac('sha256', token).update(`${domain}\u0000${nonce}\u0000${label}`).digest('hex');
}

function startFakeLlm(): Promise<Server> {
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      let body: any = {};
      try { body = JSON.parse(raw); } catch { /* keep defaults */ }
      llmBodies.push(body);
      const messages: any[] = Array.isArray(body.messages) ? body.messages : [];
      const lastUserIndex = messages.map(message => message.role).lastIndexOf('user');
      const lastUser = lastUserIndex >= 0 ? messages[lastUserIndex] : undefined;
      const prompt = typeof lastUser?.content === 'string' ? lastUser.content : '';
      const hasToolResult = messages.slice(lastUserIndex + 1).some(message => message.role === 'tool');
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      const send = (event: unknown) => res.write(`data: ${JSON.stringify(event)}\n\n`);
      if (prompt.includes('SLOW') && !hasToolResult) {
        send({ choices: [{ delta: { content: 'Working' } }] });
        const timer = setTimeout(() => {
          send({ choices: [{ delta: {}, finish_reason: 'stop' }] });
          res.write('data: [DONE]\n\n');
          res.end();
        }, 5000);
        req.on('close', () => clearTimeout(timer));
        return;
      }
      if (!hasToolResult) {
        send({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'get_selection', arguments: '{}' } }] } }] });
        send({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] });
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      send({ choices: [{ delta: { content: 'All done.' } }] });
      send({ choices: [{ delta: {}, finish_reason: 'stop' }] });
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(llmPort, '127.0.0.1', () => resolve(server));
  });
}

function startServer(): Promise<ChildProcess> {
  const configHome = mkdtempSync(join(tmpdir(), 'pholly-agent-test-'));
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [serverEntry], {
      env: {
        ...process.env,
        PHOLLY_PORT: String(port),
        PHOLLY_TOKEN: token,
        PHOLLY_STDIO: '1',
        PHOLLY_TIMEOUT: '5000',
        XDG_CONFIG_HOME: configHome,
        PHOLLY_LLM_BASE_URL: `http://127.0.0.1:${llmPort}/v1`,
        PHOLLY_LLM_API_KEY: 'test-key',
        PHOLLY_LLM_MODEL: 'test-model'
      },
      stdio: ['pipe', 'pipe', 'pipe']
    });
    let settled = false;
    const deadline = Date.now() + 8000;
    const probe = async () => {
      if (Date.now() > deadline) {
        if (!settled) { settled = true; reject(new Error('server did not start in time')); }
        return;
      }
      try {
        const response = await fetch(`http://127.0.0.1:${port}/ping`);
        if (response.ok) { if (!settled) { settled = true; resolve(child); } return; }
      } catch { /* retry */ }
      setTimeout(probe, 100);
    };
    child.on('exit', code => { if (!settled) { settled = true; reject(new Error(`server exited early with code ${code}`)); } });
    void probe();
  });
}

function registerPlugin(fileKey: string, onMessage: (message: any, socket: WebSocket) => void): Promise<{ ws: WebSocket; info: Promise<any> }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { origin: 'null' });
    let infoResolve: (value: any) => void = () => {};
    const info = new Promise<any>(resolveInfo => { infoResolve = resolveInfo; });
    let clientNonce = '';
    let serverNonce = '';
    const timer = setTimeout(() => { ws.terminate(); reject(new Error('hello timed out')); }, 4000);
    ws.on('error', error => { clearTimeout(timer); reject(error); });
    ws.on('open', () => ws.send(JSON.stringify({ type: 'hello-begin', fileKey, name: 'Agent Test', editorType: 'figma' })));
    ws.on('message', data => {
      const message = JSON.parse(data.toString());
      if (message.type === 'challenge') {
        clientNonce = message.nonce;
        serverNonce = message.serverNonce;
        ws.send(JSON.stringify({ type: 'hello', nonce: message.nonce, serverNonce: message.serverNonce, mac: macFor('hello', message.nonce, fileKey), fileKey }));
      } else if (message.type === 'ready') {
        if (message.mac !== macFor('ready', `${clientNonce}.${serverNonce}`, fileKey)) {
          clearTimeout(timer);
          ws.terminate();
          reject(new Error('server did not prove the bridge token'));
          return;
        }
        clearTimeout(timer);
        onMessage(message, ws);
        resolve({ ws, info });
      } else if (message.type === 'agent-info') {
        infoResolve(message);
      } else {
        onMessage(message, ws);
      }
    });
  });
}

function nextAgent(ws: WebSocket, predicate: (message: any) => boolean): Promise<any> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { ws.off('message', onMessage); reject(new Error('agent event timed out')); }, 5000);
    const onMessage = (data: any) => {
      const message = JSON.parse(data.toString());
      if (message.type === 'agent' && predicate(message)) {
        clearTimeout(timer);
        ws.off('message', onMessage);
        resolve(message);
      }
    };
    ws.on('message', onMessage);
  });
}

let child: ChildProcess;
let llm: Server;
let plugin: WebSocket;
let info: any;
const methods: any[] = [];
const llmBodies: any[] = [];

test.before(async () => {
  llm = await startFakeLlm();
  child = await startServer();
  const registered = await registerPlugin('agent-file', (message, socket) => {
    if (!message.method) return;
    methods.push(message);
    socket.send(JSON.stringify({ id: message.id, ok: true, result: message.method === 'get_selection' ? [] : {} }));
  });
  plugin = registered.ws;
  info = await registered.info;
});

test.after(() => {
  plugin?.close();
  child?.kill();
  llm?.close();
  (llm as any)?.closeAllConnections?.();
});

test('reports assistant configuration on connect', () => {
  assert.equal(info.configured, true);
  assert.equal(info.model, 'test-model');
});

test('streams a prompt through a tool round', async () => {
  plugin.send(JSON.stringify({ type: 'prompt', id: 'prompt-1', text: 'Inspect the selection' }));
  const start = await nextAgent(plugin, message => message.event.kind === 'tool-start');
  assert.equal(start.event.name, 'get_selection');
  const toolResult = await nextAgent(plugin, message => message.event.kind === 'tool-result');
  assert.equal(toolResult.event.ok, true);
  const done = await nextAgent(plugin, message => message.event.kind === 'done');
  assert.equal(done.event.text, 'All done.');
  assert.equal(methods.at(-1)?.method, 'get_selection');
  assert.equal(methods.at(-1)?.fileKey, 'agent-file');
});

test('passes an attached selection into the agent context', async () => {
  plugin.send(JSON.stringify({ type: 'prompt', id: 'selection-1', text: 'Rename these', selection: { count: 2, nodeIds: ['1:2', '3:4'], pageId: '0:1' } }));
  const done = await nextAgent(plugin, message => message.id === 'selection-1' && message.event.kind === 'done');
  assert.equal(done.event.text, 'All done.');
  const system = llmBodies.at(-1)?.messages?.find((message: any) => message.role === 'system')?.content;
  assert.match(system, /Figma selection of 2 nodes on page 0:1/);
  assert.match(system, /1:2, 3:4/);
});

test('rejects a prompt from a socket that has not registered', async () => {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, { origin: 'null' });
  await new Promise(resolve => socket.once('open', resolve));
  socket.send(JSON.stringify({ type: 'prompt', id: 'unauth', text: 'hello' }));
  const error = await nextAgent(socket, message => message.event.kind === 'error');
  assert.equal(error.event.code, 'UNAUTHORIZED');
  socket.close();
});

test('cancels a running prompt and refuses a concurrent one', async () => {
  plugin.send(JSON.stringify({ type: 'prompt', id: 'slow-1', text: 'SLOW please' }));
  const delta = await nextAgent(plugin, message => message.event.kind === 'text-delta');
  assert.equal(delta.event.text, 'Working');

  plugin.send(JSON.stringify({ type: 'prompt', id: 'slow-2', text: 'second' }));
  const busy = await nextAgent(plugin, message => message.event.kind === 'error' && message.id === 'slow-2');
  assert.equal(busy.event.code, 'AGENT_BUSY');

  plugin.send(JSON.stringify({ type: 'prompt-cancel', id: 'slow-1' }));
  const stopped = await nextAgent(plugin, message => message.event.kind === 'stopped' && message.id === 'slow-1');
  assert.equal(stopped.id, 'slow-1');
});
