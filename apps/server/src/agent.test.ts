import test from 'node:test';
import assert from 'node:assert/strict';
import type { AgentEvent } from '@pholly/figma-protocol';
import { prepareToolArguments, runAgent, trimHistory, type AgentRunOptions, type ChatMessage } from './agent.js';
import type { LlmConfig } from './config.js';
import type { McpToolResult } from './content.js';
import { tools } from './tools.js';

const config: LlmConfig = { baseUrl: 'https://llm.test/v1', apiKey: 'test-key', model: 'test-model', maxIterations: 4 };
const okResult: McpToolResult = { isError: false, content: [{ type: 'text', text: 'ok' }] };

function payload(value: unknown): string {
  return `data: ${JSON.stringify(value)}\n\n`;
}

function sseResponse(parts: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const part of parts) controller.enqueue(encoder.encode(part));
      controller.close();
    }
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

function textResponse(text: string): Response {
  return sseResponse([
    payload({ choices: [{ delta: { content: text } }] }),
    payload({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
    'data: [DONE]\n\n'
  ]);
}

function toolResponse(name: string, args: unknown, id = 'call_1'): Response {
  const argumentText = typeof args === 'string' ? args : JSON.stringify(args);
  return sseResponse([
    payload({ choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: argumentText } }] } }] }),
    payload({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }),
    'data: [DONE]\n\n'
  ]);
}

function scriptedFetch(responses: Response[], bodies: any[] = []): typeof fetch {
  return (async (_input: any, init?: any) => {
    bodies.push(JSON.parse(String(init?.body ?? '{}')));
    const next = responses.shift();
    if (!next) throw new Error('unexpected model request');
    return next;
  }) as typeof fetch;
}

function options(overrides: Partial<AgentRunOptions>): AgentRunOptions {
  return {
    config,
    tools,
    prompt: 'Make the card blue',
    fileKey: 'file-1',
    executeTool: async () => okResult,
    onEvent: () => {},
    ...overrides
  };
}

test('streams assistant text and finishes', async () => {
  const events: AgentEvent[] = [];
  const result = await runAgent(options({
    fetchImpl: scriptedFetch([textResponse('Hello there')]),
    onEvent: event => events.push(event)
  }));
  assert.equal(result.stopped, false);
  assert.equal(result.text, 'Hello there');
  assert.deepEqual(events, [
    { kind: 'text-delta', text: 'Hello there' },
    { kind: 'done', text: 'Hello there' }
  ]);
});

test('runs a tool round, injects no fileKey schema, and feeds the result back', async () => {
  const bodies: any[] = [];
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const events: AgentEvent[] = [];
  const result = await runAgent(options({
    fetchImpl: scriptedFetch([toolResponse('get_selection', {}), textResponse('Done')], bodies),
    executeTool: async (name, args) => {
      calls.push({ name, args });
      return { isError: false, content: [{ type: 'text', text: '[]' }] };
    },
    onEvent: event => events.push(event)
  }));
  assert.equal(result.text, 'Done');
  assert.deepEqual(calls, [{ name: 'get_selection', args: {} }]);
  assert.deepEqual(events.map(event => event.kind), ['tool-start', 'tool-result', 'text-delta', 'done']);
  assert.equal(bodies.length, 2);
  assert.equal(bodies[1].messages.some((message: any) => message.role === 'tool'), true);
  const names = bodies[0].tools.map((tool: any) => tool.function.name);
  assert.equal(names.includes('delete_nodes'), false);
  const getSelection = bodies[0].tools.find((tool: any) => tool.function.name === 'get_selection');
  assert.equal('fileKey' in getSelection.function.parameters.properties, false);
  const bind = bodies[0].tools.find((tool: any) => tool.function.name === 'bind_variable');
  assert.equal(bind.function.parameters.properties.variableId.type, 'string');
});

test('refuses blocked tools without executing them', async () => {
  const calls: string[] = [];
  const events: AgentEvent[] = [];
  await runAgent(options({
    fetchImpl: scriptedFetch([toolResponse('delete_nodes', { nodeIds: ['1'], confirm: true }), textResponse('No.')]),
    executeTool: async name => { calls.push(name); return okResult; },
    onEvent: event => events.push(event)
  }));
  assert.deepEqual(calls, []);
  const toolResult = events.find(event => event.kind === 'tool-result');
  assert.equal(toolResult?.kind === 'tool-result' && toolResult.ok, false);
  assert.match(toolResult?.kind === 'tool-result' ? toolResult.summary : '', /disabled/);
});

test('keeps inspection text-only for the assistant', () => {
  assert.equal(prepareToolArguments('inspect_selection', { depth: 2 }).includeScreenshot, false);
  assert.equal(prepareToolArguments('inspect_selection', { includeScreenshot: true }).includeScreenshot, false);
});

test('forces confirmDelete off for render_design and sanitizes batch operations', async () => {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  await runAgent(options({
    fetchImpl: scriptedFetch([
      toolResponse('render_design', { tree: { type: 'FRAME' }, confirmDelete: true }),
      textResponse('ok')
    ]),
    executeTool: async (name, args) => { calls.push({ name, args }); return okResult; }
  }));
  assert.equal(calls[0].args.confirmDelete, false);

  const batchCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
  await runAgent(options({
    fetchImpl: scriptedFetch([
      toolResponse('batch', { operations: [{ method: 'render_design', params: { tree: { type: 'FRAME' }, confirmDelete: true } }] }),
      textResponse('ok')
    ]),
    executeTool: async (name, args) => { batchCalls.push({ name, args }); return okResult; }
  }));
  const operations = batchCalls[0].args.operations as Array<{ params: Record<string, unknown> }>;
  assert.equal(operations[0].params.confirmDelete, false);
});

test('a blocked batch operation prevents the whole batch', async () => {
  const calls: string[] = [];
  const events: AgentEvent[] = [];
  await runAgent(options({
    fetchImpl: scriptedFetch([
      toolResponse('batch', { operations: [{ method: 'delete_nodes', params: { nodeIds: ['1'], confirm: true } }] }),
      textResponse('No.')
    ]),
    executeTool: async name => { calls.push(name); return okResult; },
    onEvent: event => events.push(event)
  }));
  assert.deepEqual(calls, []);
  const toolResult = events.find(event => event.kind === 'tool-result');
  assert.match(toolResult?.kind === 'tool-result' ? toolResult.summary : '', /disabled/);
});

test('stops at the iteration cap', async () => {
  let requests = 0;
  const result = await runAgent(options({
    config: { ...config, maxIterations: 2 },
    fetchImpl: async () => { requests++; return toolResponse('get_metadata', {}); },
    executeTool: async () => okResult
  }));
  assert.equal(requests, 2);
  assert.equal(result.error?.code, 'MAX_ITERATIONS');
});

test('reports malformed tool arguments without executing the tool', async () => {
  const calls: string[] = [];
  const events: AgentEvent[] = [];
  await runAgent(options({
    fetchImpl: scriptedFetch([toolResponse('get_node', '{'), textResponse('ok')]),
    executeTool: async name => { calls.push(name); return okResult; },
    onEvent: event => events.push(event)
  }));
  assert.deepEqual(calls, []);
  const toolResult = events.find(event => event.kind === 'tool-result');
  assert.match(toolResult?.kind === 'tool-result' ? toolResult.summary : '', /Invalid tool arguments/);
});

test('aborts a running request', async () => {
  const controller = new AbortController();
  const events: AgentEvent[] = [];
  const run = runAgent(options({
    signal: controller.signal,
    fetchImpl: ((_input: any, init?: any) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
    })) as typeof fetch,
    onEvent: event => events.push(event)
  }));
  setTimeout(() => controller.abort(), 10);
  const result = await run;
  assert.equal(result.stopped, true);
  assert.deepEqual(events.at(-1), { kind: 'stopped' });
});

test('trims history at user turn boundaries but keeps the original task', () => {
  const messages: ChatMessage[] = [
    { role: 'user', content: 'one' },
    { role: 'assistant', content: 'a'.repeat(80) },
    { role: 'user', content: 'two' },
    { role: 'assistant', content: 'b'.repeat(80) },
    { role: 'user', content: 'three' },
    { role: 'assistant', content: 'c' }
  ];
  const trimmed = trimHistory(messages, 100);
  assert.deepEqual(trimmed.map(message => message.role === 'user' ? message.content : `${message.role}:${message.content}`), [
    'one',
    'three',
    'assistant:c'
  ]);
});

test('omits old tool output before dropping the task', () => {
  const messages: ChatMessage[] = [
    { role: 'user', content: 'TASK' },
    {
      role: 'assistant',
      content: null,
      tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'get_document', arguments: '{}' } }]
    },
    { role: 'tool', tool_call_id: 'call_1', content: 'x'.repeat(5000) },
    { role: 'assistant', content: 'done' }
  ];
  const trimmed = trimHistory(messages, 500);
  assert.equal(trimmed[0].role, 'user');
  assert.equal(trimmed[0].role === 'user' ? trimmed[0].content : '', 'TASK');
  assert.equal(trimmed[2].role, 'tool');
  assert.equal(trimmed[2].role === 'tool' ? trimmed[2].content : '', '[tool output omitted to save context]');
  assert.equal(trimmed.at(-1)?.role, 'assistant');
});

test('keeps the newest user instruction when the budget is very small', () => {
  const messages: ChatMessage[] = [
    { role: 'user', content: 'TASK' },
    { role: 'assistant', content: 'x'.repeat(300) },
    { role: 'user', content: 'continue' },
    { role: 'assistant', content: 'y'.repeat(300) }
  ];
  const trimmed = trimHistory(messages, 60);
  assert.deepEqual(trimmed.map(message => message.role === 'user' ? message.content : message.role), ['TASK', 'continue']);
});
