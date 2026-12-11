import test from 'node:test';
import assert from 'node:assert/strict';
import type { AgentEvent } from '@pholly/figma-protocol';
import { ASSISTANT_TRUNCATION_NOTE, MAX_ASSISTANT_TEXT_CHARS, blockedToolReason, prepareToolArguments, runAgent, toFunctionTools, trimHistory, type AgentRunOptions, type ChatMessage } from './agent.js';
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

test('AGT-001 regression: assistant cannot export assets, save screenshots, or create images', async () => {
  const dangerousTools = ['export_selection_assets', 'save_screenshots', 'create_image'];

  for (const name of dangerousTools) {
    const calls: string[] = [];
    const events: AgentEvent[] = [];
    await runAgent(options({
      fetchImpl: scriptedFetch([
        toolResponse(name, { nodeId: '1', outputDir: '/tmp' }),
        textResponse('Blocked.')
      ]),
      executeTool: async called => { calls.push(called); return okResult; },
      onEvent: event => events.push(event)
    }));
    assert.deepEqual(calls, [], `Assistant must not execute ${name}`);
    const toolResult = events.find(event => event.kind === 'tool-result');
    assert.equal(toolResult?.kind === 'tool-result' && toolResult.ok, false);
    assert.match(toolResult?.kind === 'tool-result' ? toolResult.summary : '', /disabled/);

    // Also assert batch containing this dangerous tool is blocked
    const batchCalls: string[] = [];
    const batchEvents: AgentEvent[] = [];
    await runAgent(options({
      fetchImpl: scriptedFetch([
        toolResponse('batch', { operations: [{ method: name, params: { nodeId: '1' } }] }),
        textResponse('Blocked.')
      ]),
      executeTool: async called => { batchCalls.push(called); return okResult; },
      onEvent: event => batchEvents.push(event)
    }));
    assert.deepEqual(batchCalls, [], `Batch containing ${name} must not be executed`);
    const batchResult = batchEvents.find(event => event.kind === 'tool-result');
    assert.match(batchResult?.kind === 'tool-result' ? batchResult.summary : '', /disabled/);
  }

  // Verify MCP tool list is unchanged and still includes these tools and edit tools
  const mcpToolNames = tools.map(t => t.name);
  assert.ok(mcpToolNames.includes('export_selection_assets'), 'MCP tools must retain export_selection_assets');
  assert.ok(mcpToolNames.includes('save_screenshots'), 'MCP tools must retain save_screenshots');
  assert.ok(mcpToolNames.includes('create_image'), 'MCP tools must retain create_image');
  assert.ok(mcpToolNames.includes('set_text_content'), 'MCP tools must retain set_text_content');
  assert.ok(mcpToolNames.includes('render_design'), 'MCP tools must retain render_design');
  assert.ok(mcpToolNames.includes('rename_style'), 'MCP tools must retain rename_style');
});

test('UI-004 regression: runAgent caps assistant text and stops emitting deltas past the limit', async () => {
  const hugeChunk = 'x'.repeat(100_000);
  const events: AgentEvent[] = [];
  const result = await runAgent(options({
    fetchImpl: scriptedFetch([
      // Emit 4 chunks of 100,000 chars = 400,000 chars total (exceeds 250,000 limit)
      sseResponse([
        payload({ choices: [{ delta: { content: hugeChunk } }] }),
        payload({ choices: [{ delta: { content: hugeChunk } }] }),
        payload({ choices: [{ delta: { content: hugeChunk } }] }),
        payload({ choices: [{ delta: { content: hugeChunk } }] }),
        payload({ choices: [{ delta: {}, finish_reason: 'stop' }] })
      ])
    ]),
    onEvent: event => events.push(event)
  }));

  const deltas = events.filter((e): e is { kind: 'text-delta'; text: string } => e.kind === 'text-delta');
  const totalDeltaChars = deltas.reduce((sum, d) => sum + d.text.length, 0);
  assert.equal(totalDeltaChars, MAX_ASSISTANT_TEXT_CHARS + ASSISTANT_TRUNCATION_NOTE.length, 'Streamed text must stop at the cap and include the truncation note');
  assert.equal(deltas.at(-1)?.text, ASSISTANT_TRUNCATION_NOTE);
  assert.equal(result.text.length, MAX_ASSISTANT_TEXT_CHARS + ASSISTANT_TRUNCATION_NOTE.length);
  assert.equal(result.text.endsWith(ASSISTANT_TRUNCATION_NOTE), true);
  const done = events.find(event => event.kind === 'done');
  assert.equal(done?.kind === 'done' && done.text.endsWith(ASSISTANT_TRUNCATION_NOTE), true);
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

test('normalizes batch operation aliases and blocks dangerous aliases', () => {
  const prepared = prepareToolArguments('batch', {
    operations: [{ tool: 'render_design', arguments: { tree: { type: 'FRAME' }, confirmDelete: true } }]
  });
  const ops = prepared.operations as Array<{ method: string; params: Record<string, unknown> }>;
  assert.equal(ops[0].method, 'render_design');
  assert.equal(ops[0].params.confirmDelete, false);
  assert.match(String(blockedToolReason('batch', { operations: [{ tool: 'delete_nodes', arguments: { nodeIds: ['1'] } }] })), /disabled/);
});

test('normalizes union schema types toward string and adds low-budget hint when rounds are low', async () => {
  const fnTools = toFunctionTools(tools);
  const setText = fnTools.find(t => t.function.name === 'set_text_properties')!.function.parameters as any;
  assert.equal(setText.properties.properties.properties.lineHeight.type, 'string');
  assert.equal(setText.properties.properties.properties.color.type, 'string');

  const bodies: any[] = [];
  const responses = [
    toolResponse('get_selection', {}),
    toolResponse('get_styles', {}),
    toolResponse('get_styles', {}),
    toolResponse('get_styles', {}),
    textResponse('Done')
  ];
  await runAgent(options({
    config: { ...config, maxIterations: 8 },
    fetchImpl: scriptedFetch(responses, bodies),
    executeTool: async () => okResult
  }));
  const toolMessages = bodies[4].messages.filter((m: any) => m.role === 'tool');
  assert.match(toolMessages[3].content, /Budget note: 4 round\(s\) remaining/);
});
