import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { withConfigHome, withFakeFetch } from './test-scaffolding.js';
import { PROVIDER_PRESETS, getPreset } from './config/presets.js';
import { readConfigFile } from './config/store.js';
import { dispatchCli } from './cli.js';
import { resolveInitProfileName } from './cli/config.js';

test('provider presets contain OpenAI, Groq, DeepSeek, Ollama and normalize IDs', () => {
  assert.ok(PROVIDER_PRESETS.length >= 7);
  assert.equal(getPreset('openai')?.baseUrl, 'https://api.openai.com/v1');
  assert.equal(getPreset('deepseek')?.baseUrl, 'https://api.deepseek.com/v1');
  assert.equal(getPreset('ollama')?.requiresKey, false);
  assert.equal(getPreset('groq')?.requiresKey, true);
  assert.equal(getPreset('OpenRouter')?.id, 'openrouter');
});

test('config init --non-interactive writes configuration and sets active profile', async () => {
  await withConfigHome(async dir => {
    const configPath = join(dir, 'pholly-figma-mcp', 'config.json');

    // 1. Passing --key must fail with security error (argv/ps leak prevention)
    const insecureRes = await dispatchCli([
      '--config', configPath,
      'config', 'init',
      '--non-interactive',
      '--preset', 'deepseek',
      '--key', 'test-insecure-key'
    ]);
    assert.equal(insecureRes.exitCode, 2);

    // 2. Using --key-ref succeeds
    const res = await dispatchCli([
      '--config', configPath,
      'config', 'init',
      '--non-interactive',
      '--preset', 'deepseek',
      '--model', 'deepseek-chat',
      '--key-ref', 'env:DEEPSEEK_API_KEY'
    ]);

    assert.equal(res.exitCode, 0);

    const config = readConfigFile(configPath);
    assert.equal(config?.version, 1);
    assert.equal(config?.llm?.active, 'deepseek');
    assert.equal(config?.llm?.profiles?.deepseek?.baseUrl, 'https://api.deepseek.com/v1');
    assert.equal(config?.llm?.profiles?.deepseek?.model, 'deepseek-chat');
    assert.equal(config?.llm?.profiles?.deepseek?.apiKeyRef, 'env:DEEPSEEK_API_KEY');

    // 3. Using --profile with --preset saves under the explicit profile name
    const profileRes = await dispatchCli([
      '--config', configPath,
      'config', 'init',
      '--non-interactive',
      '--preset', 'deepseek',
      '--profile', 'work-deepseek',
      '--model', 'deepseek-chat',
      '--key-ref', 'env:WORK_KEY'
    ]);
    assert.equal(profileRes.exitCode, 0);

    const updatedConfig = readConfigFile(configPath);
    assert.equal(updatedConfig?.llm?.active, 'work-deepseek');
    assert.equal(updatedConfig?.llm?.profiles?.['work-deepseek']?.baseUrl, 'https://api.deepseek.com/v1');
    assert.equal(updatedConfig?.llm?.profiles?.['work-deepseek']?.apiKeyRef, 'env:WORK_KEY');

    // 4. Custom base-url without model in non-interactive fails and writes no orphan keys
    const missingModelRes = await dispatchCli([
      '--config', configPath,
      'config', 'init',
      '--non-interactive',
      '--profile', 'custom',
      '--base-url', 'http://127.0.0.1:8000/v1'
    ]);
    assert.equal(missingModelRes.exitCode, 2);
    assert.equal(existsSync(join(dir, 'pholly-figma-mcp', 'secrets', 'custom.key')), false);
  });
});

test('resolveInitProfileName honors explicit --profile and falls back to preset id or default', () => {
  // Explicit profile always wins
  assert.equal(resolveInitProfileName('work-profile', 'openai'), 'work-profile');
  assert.equal(resolveInitProfileName('custom', undefined), 'custom');
  assert.equal(resolveInitProfileName('  trimmed  ', 'deepseek'), 'trimmed');

  // Without explicit profile, falls back to preset ID
  assert.equal(resolveInitProfileName(undefined, 'openai'), 'openai');
  assert.equal(resolveInitProfileName('', 'groq'), 'groq');
  assert.equal(resolveInitProfileName('   ', 'anthropic'), 'anthropic');

  // Without either, defaults to 'default'
  assert.equal(resolveInitProfileName(undefined, undefined), 'default');
  assert.equal(resolveInitProfileName('', ''), 'default');
});

test('config models lists available models and updates active model with --set', async () => {
  await withConfigHome(async dir => {
    const configPath = join(dir, 'pholly-figma-mcp', 'config.json');

    await dispatchCli([
      '--config', configPath,
      'config', 'init',
      '--non-interactive',
      '--preset', 'ollama',
      '--model', 'llama3.2'
    ]);

    await withFakeFetch(
      async (url) => {
        if (String(url).endsWith('/models')) {
          return new Response(JSON.stringify({
            data: [
              { id: 'llama3.2' },
              { id: 'mistral:latest' },
              { id: 'qwen2.5:14b' }
            ]
          }), { status: 200 });
        }
        return new Response('Not found', { status: 404 });
      },
      async () => {
        // 1. Query models
        let output = '';
        const origLog = console.log;
        console.log = (msg: unknown) => { output += `${String(msg)}\n`; };
        try {
          const res = await dispatchCli(['--config', configPath, 'config', 'models']);
          assert.equal(res.exitCode, 0);
          assert.match(output, /llama3\.2 \(current\)/);
          assert.match(output, /mistral:latest/);
          assert.match(output, /qwen2\.5:14b/);
        } finally {
          console.log = origLog;
        }

        // 2. Set model
        const setRes = await dispatchCli(['--config', configPath, 'config', 'models', '--set', 'qwen2.5:14b']);
        assert.equal(setRes.exitCode, 0);

        const updated = readConfigFile(configPath);
        assert.equal(updated?.llm?.profiles?.ollama?.model, 'qwen2.5:14b');
      }
    );
  });
});
