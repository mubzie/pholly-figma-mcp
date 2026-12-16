import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadLlmConfig } from './config.js';

function withConfigHome<T>(run: (dir: string) => T): T {
  const previous = process.env.XDG_CONFIG_HOME;
  const dir = mkdtempSync(join(tmpdir(), 'pholly-config-'));
  process.env.XDG_CONFIG_HOME = dir;
  try {
    return run(dir);
  } finally {
    if (previous === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = previous;
  }
}

test('environment variables configure the provider and normalize the URL', () => {
  withConfigHome(() => {
    const config = loadLlmConfig({
      PHOLLY_LLM_BASE_URL: 'https://api.example.com/v1/',
      PHOLLY_LLM_API_KEY: 'secret',
      PHOLLY_LLM_MODEL: 'model-a',
      PHOLLY_LLM_MAX_ITERATIONS: '5'
    });
    assert.deepEqual(config, {
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'secret',
      model: 'model-a',
      maxIterations: 5
    });
  });
});

test('config.json is used when environment values are absent', () => {
  withConfigHome(dir => {
    mkdirSync(join(dir, 'pholly-figma-mcp'), { recursive: true });
    writeFileSync(join(dir, 'pholly-figma-mcp', 'config.json'), JSON.stringify({
      llm: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'llama3.2' }
    }));
    assert.deepEqual(loadLlmConfig({}), {
      baseUrl: 'http://127.0.0.1:11434/v1',
      apiKey: '',
      model: 'llama3.2',
      maxIterations: 24
    });
    assert.equal(loadLlmConfig({ PHOLLY_LLM_MODEL: 'override' })?.model, 'override');
  });
});

test('non-loopback providers need a key and the URL must be http(s)', () => {
  withConfigHome(() => {
    assert.equal(loadLlmConfig({ PHOLLY_LLM_BASE_URL: 'https://api.example.com/v1', PHOLLY_LLM_MODEL: 'm' }), null);
    assert.equal(loadLlmConfig({ PHOLLY_LLM_BASE_URL: 'ftp://api.example.com/v1', PHOLLY_LLM_API_KEY: 'k', PHOLLY_LLM_MODEL: 'm' }), null);
    assert.equal(loadLlmConfig({ PHOLLY_LLM_BASE_URL: 'http://localhost:11434/v1', PHOLLY_LLM_MODEL: 'm' })?.apiKey, '');
  });
});

test('iteration count is clamped to a safe range', () => {
  withConfigHome(() => {
    const base = { PHOLLY_LLM_BASE_URL: 'https://api.example.com/v1', PHOLLY_LLM_API_KEY: 'k', PHOLLY_LLM_MODEL: 'm' };
    assert.equal(loadLlmConfig({ ...base, PHOLLY_LLM_MAX_ITERATIONS: '0' })?.maxIterations, 1);
    assert.equal(loadLlmConfig({ ...base, PHOLLY_LLM_MAX_ITERATIONS: '999' })?.maxIterations, 40);
    assert.equal(loadLlmConfig({ ...base, PHOLLY_LLM_MAX_ITERATIONS: 'nope' })?.maxIterations, 24);
  });
});
