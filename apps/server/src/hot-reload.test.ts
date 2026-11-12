import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { withConfigHome, withFakeFetch } from './test-scaffolding.js';
import { createConfigState, startConfigWatcher } from './config/watch.js';
import { writeConfigFile } from './config/store.js';
import { dispatchCli } from './cli.js';
import { bridgeMac, getOrCreateToken } from './token.js';

test('watcher updates config on valid changes and retains old config on invalid edits', async () => {
  await withConfigHome(async dir => {
    const configPath = join(dir, 'pholly-figma-mcp', 'config.json');

    // 1. Initial valid config
    writeConfigFile(configPath, {
      version: 1,
      llm: {
        active: 'ollama',
        profiles: {
          ollama: {
            baseUrl: 'http://127.0.0.1:11434/v1',
            model: 'llama3.1'
          }
        }
      }
    });

    const state = createConfigState(configPath);
    assert.equal(state.current?.model, 'llama3.1');

    let reloadedCount = 0;
    const watcher = startConfigWatcher(state, {
      configPath,
      debounceMs: 20,
      pollIntervalMs: 50,
      onReload: () => { reloadedCount++; }
    });

    try {
      // 2. Modify config on disk
      writeConfigFile(configPath, {
        version: 1,
        llm: {
          active: 'ollama',
          profiles: {
            ollama: {
              baseUrl: 'http://127.0.0.1:11434/v1',
              model: 'llama3.2'
            }
          }
        }
      });

      // Wait for debounce/poll
      await new Promise(r => setTimeout(r, 120));
      assert.equal(state.current?.model, 'llama3.2');
      assert.ok(reloadedCount >= 1);

      // 3. Write invalid JSON to disk
      writeFileSync(configPath, '{ invalid json');
      await new Promise(r => setTimeout(r, 120));

      // Assert old valid config is retained
      assert.equal(state.current?.model, 'llama3.2');
      assert.ok(state.error !== undefined);
    } finally {
      watcher.stop();
    }
  });
});

test('manual reload via watcher reload() method', async () => {
  await withConfigHome(async dir => {
    const configPath = join(dir, 'pholly-figma-mcp', 'config.json');
    writeConfigFile(configPath, {
      version: 1,
      llm: {
        active: 'test',
        profiles: {
          test: {
            baseUrl: 'http://127.0.0.1:11434/v1',
            model: 'model-v1'
          }
        }
      }
    });

    const state = createConfigState(configPath);
    const watcher = startConfigWatcher(state, { configPath });

    try {
      writeConfigFile(configPath, {
        version: 1,
        llm: {
          active: 'test',
          profiles: {
            test: {
              baseUrl: 'http://127.0.0.1:11434/v1',
              model: 'model-v2'
            }
          }
        }
      });

      const success = watcher.reload();
      assert.equal(success, true);
      assert.equal(state.current?.model, 'model-v2');
    } finally {
      watcher.stop();
    }
  });
});

test('config show --remote queries running leader and handles responses', async () => {
  const secretKey = 'sk-proj-secret-1234567890';
  const mockLeaderResponse = {
    version: '0.3.0',
    source: {
      file: '/etc/pholly.json',
      profile: 'openai',
      envOverrides: ['PHOLLY_LLM_MODEL']
    },
    llm: {
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4.1-mini',
      maxIterations: 24,
      apiKey: {
        configured: true,
        source: 'plaintext',
        fingerprint: '…7890',
        plaintext: true
      }
    }
  };

  const token = getOrCreateToken();
  await withFakeFetch(
    async (url, init) => {
      const urlStr = String(url);
      if (urlStr.includes('/prove')) {
        const u = new URL(urlStr);
        const nonce = u.searchParams.get('nonce') ?? '';
        return new Response(JSON.stringify({ mac: bridgeMac(token, 'prove', nonce, 'leader') }), { status: 200 });
      }
      const authHeader = (init?.headers as Record<string, string>)?.Authorization;
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });
      }
      return new Response(JSON.stringify(mockLeaderResponse), { status: 200 });
    },
    async () => {
      let output = '';
      const origLog = console.log;
      console.log = (msg: unknown) => { output += `${String(msg)}\n`; };
      try {
        const res = await dispatchCli(['config', 'show', '--remote']);
        assert.equal(res.exitCode, 0);
        assert.match(output, /Running Leader Configuration/);
        assert.match(output, /gpt-4\.1-mini/);
        assert.match(output, /…7890/);
        assert.equal(output.includes(secretKey), false);

        output = '';
        const jsonRes = await dispatchCli(['config', 'show', '--remote', '--json']);
        assert.equal(jsonRes.exitCode, 0);
        const parsed = JSON.parse(output);
        assert.equal(parsed.llm.model, 'gpt-4.1-mini');
        assert.equal(parsed.llm.apiKey.fingerprint, '…7890');
      } finally {
        console.log = origLog;
      }
    }
  );
});
