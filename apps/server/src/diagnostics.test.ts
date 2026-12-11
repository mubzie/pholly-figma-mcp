import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { withConfigHome, withFakeFetch } from './test-scaffolding.js';
import { writeConfigFile } from './config/store.js';
import { dispatchCli } from './cli.js';
import { runDoctorDiagnostics } from './cli/doctor.js';

test('config test succeeds when provider returns 200 OK', async () => {
  await withConfigHome(async dir => {
    const configPath = join(dir, 'pholly-figma-mcp', 'config.json');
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

    await withFakeFetch(
      async (url) => {
        if (String(url).endsWith('/models')) {
          return new Response(JSON.stringify({ data: [{ id: 'llama3.2' }] }), { status: 200 });
        }
        return new Response('Not found', { status: 404 });
      },
      async () => {
        const res = await dispatchCli(['--config', configPath, 'config', 'test']);
        assert.equal(res.exitCode, 0);
      }
    );
  });
});

test('config test returns exit code 3 on provider auth failure', async () => {
  await withConfigHome(async dir => {
    const configPath = join(dir, 'pholly-figma-mcp', 'config.json');
    writeConfigFile(configPath, {
      version: 1,
      llm: {
        active: 'openai',
        profiles: {
          openai: {
            baseUrl: 'https://api.openai.com/v1',
            model: 'gpt-4.1',
            apiKey: 'bad-key-1234'
          }
        }
      }
    });

    await withFakeFetch(
      async () => {
        return new Response(JSON.stringify({ error: { message: 'Invalid API key' } }), { status: 401 });
      },
      async () => {
        const res = await dispatchCli(['--config', configPath, 'config', 'test']);
        assert.equal(res.exitCode, 3);
      }
    );
  });
});

test('doctor identifies configuration status and emits structured report', async () => {
  await withConfigHome(async dir => {
    const configPath = join(dir, 'pholly-figma-mcp', 'config.json');
    const secret = 'sk-proj-super-secret-doctor-12345';
    writeConfigFile(configPath, {
      version: 1,
      llm: {
        active: 'openai',
        profiles: {
          openai: {
            baseUrl: 'https://api.openai.com/v1',
            model: 'gpt-4o',
            apiKey: secret
          }
        }
      }
    });

    await withFakeFetch(
      async (url) => {
        if (String(url).includes('/models')) {
          return new Response(JSON.stringify({ data: [] }), { status: 200 });
        }
        // Simulating no bridge running on 127.0.0.1:1995
        throw new Error('connect ECONNREFUSED 127.0.0.1:1995');
      },
      async () => {
        const report = await runDoctorDiagnostics({
          configPath,
          quiet: false,
          noColor: true
        });

        assert.equal(typeof report.ok, 'boolean');
        assert.ok(report.checks.length >= 4);

        // Check IDs
        const ids = report.checks.map(c => c.id);
        assert.ok(ids.includes('config_exists'));
        assert.ok(ids.includes('config_json'));
        assert.ok(ids.includes('config_resolution'));
        assert.ok(ids.includes('provider_reachability'));

        // Ensure secrets are never leaked in messages or details
        const serialized = JSON.stringify(report);
        assert.equal(serialized.includes(secret), false);

        // Run doctor via CLI
        let output = '';
        const origLog = console.log;
        console.log = (msg: unknown) => { output += `${String(msg)}\n`; };
        try {
          const cliRes = await dispatchCli(['--config', configPath, 'doctor', '--json']);
          assert.equal(output.includes(secret), false);
          const parsedCli = JSON.parse(output);
          assert.equal(typeof parsedCli.ok, 'boolean');
        } finally {
          console.log = origLog;
        }
      }
    );
  });
});

test('doctor resolves secret refs and probes provider with effective key', async () => {
  await withConfigHome(async dir => {
    const configPath = join(dir, 'pholly-figma-mcp', 'config.json');
    const secretsDir = join(dir, 'pholly-figma-mcp', 'secrets');
    mkdirSync(secretsDir, { recursive: true, mode: 0o700 });
    const keyPath = join(secretsDir, 'secret.key');
    const secretKey = 'sk-from-file-secret-999';
    writeFileSync(keyPath, `${secretKey}\n`, { mode: 0o600 });

    writeConfigFile(configPath, {
      version: 1,
      llm: {
        active: 'deepseek',
        profiles: {
          deepseek: {
            baseUrl: 'https://api.deepseek.com/v1',
            model: 'deepseek-chat',
            apiKeyRef: `file:${keyPath}`
          }
        }
      }
    });

    await withFakeFetch(
      async (url, init) => {
        if (String(url).includes('/models')) {
          const auth = (init?.headers as Record<string, string>)?.Authorization;
          if (auth === `Bearer ${secretKey}`) {
            return new Response(JSON.stringify({ data: [{ id: 'deepseek-chat' }] }), { status: 200 });
          }
          return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });
        }
        throw new Error('connect ECONNREFUSED 127.0.0.1:1995');
      },
      async () => {
        const report = await runDoctorDiagnostics({
          configPath,
          quiet: false,
          noColor: true
        });

        const secretCheck = report.checks.find(c => c.id === 'secret_resolution');
        assert.ok(secretCheck);
        assert.equal(secretCheck.status, 'pass');

        const providerCheck = report.checks.find(c => c.id === 'provider_reachability');
        assert.ok(providerCheck);
        assert.equal(providerCheck.status, 'pass');
      }
    );
  });
});
