import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { withConfigHome, withFakeFetch } from './test-scaffolding.js';
import { createConfigState, startConfigWatcher, type ConfigState } from './config/watch.js';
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


test('CFG-002 regression: removing API key clears state.current; corrupt JSON keeps it', async () => {
  await withConfigHome(async dir => {
    const configPath = join(dir, 'pholly-figma-mcp', 'config.json');

    // 1. Valid non-loopback profile with an inline key
    writeConfigFile(configPath, {
      version: 1,
      llm: {
        active: 'openai',
        profiles: {
          openai: {
            baseUrl: 'https://api.openai.com/v1',
            model: 'gpt-4.1-mini',
            apiKey: 'sk-test-key-to-be-revoked'
          }
        }
      }
    });

    const state = createConfigState(configPath);
    assert.equal(state.current?.model, 'gpt-4.1-mini');
    assert.equal(state.current?.apiKey, 'sk-test-key-to-be-revoked');

    const errors: string[] = [];
    const watcher = startConfigWatcher(state, {
      configPath,
      debounceMs: 10,
      logger: {
        info: () => {},
        error: msg => { errors.push(msg); }
      }
    });

    try {
      // 2. Replace with the same profile but NO apiKey / apiKeyRef.
      //    resolveLlmConfig will throw CONFIG_KEY_MISSING.
      //    The watcher must NOT keep the old key.
      writeConfigFile(configPath, {
        version: 1,
        llm: {
          active: 'openai',
          profiles: {
            openai: {
              baseUrl: 'https://api.openai.com/v1',
              model: 'gpt-4.1-mini'
            }
          }
        }
      });

      // Force a synchronous reload instead of waiting for debounce
      const result = watcher.reload();
      assert.equal(result, false, 'reload should report failure');
      assert.equal(state.current, null,
        'state.current must be null after key removal — the old key must not survive');
      assert.ok(state.error, 'state.error should be set');
      assert.ok(
        errors.some(e => e.includes('assistant disabled')),
        'log should say assistant is disabled, not "keeping previous config"'
      );

      // 3. Now write corrupt JSON — the watcher must keep the *current* state
      //    (which is null after step 2), and must NOT somehow resurrect the old key.
      //    But more importantly, test the invariant for the case where state.current
      //    was valid before the corruption: set up a good loopback config first.
      writeConfigFile(configPath, {
        version: 1,
        llm: {
          active: 'local',
          profiles: {
            local: {
              baseUrl: 'http://127.0.0.1:11434/v1',
              model: 'llama3.2'
            }
          }
        }
      });
      watcher.reload();
      assert.equal((state as ConfigState).current?.model, 'llama3.2');

      // Now corrupt it
      writeFileSync(configPath, '{');
      const corruptResult = watcher.reload();
      assert.equal(corruptResult, false);
      // Previous good config is kept on corrupt JSON
      assert.equal((state as ConfigState).current?.model, 'llama3.2',
        'corrupt JSON must keep the previous valid config');
      assert.ok(
        errors.some(e => e.includes('keeping previous config')),
        'log should say "keeping previous config" for corrupt JSON'
      );
    } finally {
      watcher.stop();
    }
  });
});
