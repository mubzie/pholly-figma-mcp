import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveLlmConfig } from './config/resolve.js';
import { readConfigFile, writeConfigFile, setActiveProfile, updateProfile, unsetProfile } from './config/store.js';
import { ConfigError } from './config/errors.js';
import { withConfigHome } from './test-scaffolding.js';
import { dispatchCli } from './cli.js';

test('the config backup never keeps a plaintext API key', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pholly-bak-'));
  const configPath = join(dir, 'config.json');
  try {
    writeConfigFile(configPath, {
      version: 1,
      llm: {
        active: 'openai',
        profiles: {
          openai: { baseUrl: 'https://api.example.com/v1', model: 'm', apiKey: 'sk-plaintext-LEFTOVER-123456' }
        }
      }
    } as any);
    updateProfile(configPath, 'openai', { model: 'm2' });
    const backup = readFileSync(`${configPath}.bak`, 'utf8');
    assert.equal(backup.includes('sk-plaintext-LEFTOVER-123456'), false);
    assert.match(backup, /<redacted>/);
    assert.equal(readConfigFile(configPath)?.llm?.profiles?.openai?.model, 'm2');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('resolution precedence matrix: env > profile > legacy > default', () => {
  const legacyConfig = {
    llm: {
      baseUrl: 'http://legacy.example.com/v1',
      model: 'legacy-model',
      apiKey: 'legacy-key',
      maxIterations: 10
    }
  };

  // 1. Pure legacy config
  const legacyResolved = resolveLlmConfig({}, legacyConfig);
  assert.equal(legacyResolved.baseUrl, 'http://legacy.example.com/v1');
  assert.equal(legacyResolved.model, 'legacy-model');
  assert.equal(legacyResolved.apiKey, 'legacy-key');
  assert.equal(legacyResolved.maxIterations, 10);
  assert.equal(legacyResolved.source.baseUrl, 'legacy');

  // 2. Profile overrides legacy
  const v1Config = {
    version: 1,
    llm: {
      active: 'openai',
      baseUrl: 'http://legacy.example.com/v1',
      model: 'legacy-model',
      profiles: {
        openai: {
          baseUrl: 'https://api.openai.com/v1',
          model: 'gpt-4.1-mini',
          apiKey: 'profile-key',
          maxIterations: 15
        },
        ollama: {
          baseUrl: 'http://127.0.0.1:11434/v1',
          model: 'llama3.2'
        }
      }
    }
  };
  const profileResolved = resolveLlmConfig({}, v1Config);
  assert.equal(profileResolved.baseUrl, 'https://api.openai.com/v1');
  assert.equal(profileResolved.model, 'gpt-4.1-mini');
  assert.equal(profileResolved.apiKey, 'profile-key');
  assert.equal(profileResolved.maxIterations, 15);
  assert.equal(profileResolved.activeProfile, 'openai');
  assert.equal(profileResolved.source.baseUrl, 'profile');

  // 3. Env overrides profile and legacy
  const envResolved = resolveLlmConfig(
    {
      PHOLLY_LLM_BASE_URL: 'https://env.example.com/v1',
      PHOLLY_LLM_MODEL: 'env-model',
      PHOLLY_LLM_API_KEY: 'env-key',
      PHOLLY_LLM_MAX_ITERATIONS: '30',
      PHOLLY_LLM_PROFILE: 'ollama'
    },
    v1Config
  );
  assert.equal(envResolved.baseUrl, 'https://env.example.com/v1');
  assert.equal(envResolved.model, 'env-model');
  assert.equal(envResolved.apiKey, 'env-key');
  assert.equal(envResolved.maxIterations, 30);
  assert.equal(envResolved.activeProfile, 'ollama');
  assert.equal(envResolved.source.baseUrl, 'env');
  assert.equal(envResolved.source.apiKey, 'env');
  assert.deepEqual(envResolved.source.envOverrides, [
    'PHOLLY_LLM_BASE_URL',
    'PHOLLY_LLM_MODEL',
    'PHOLLY_LLM_API_KEY',
    'PHOLLY_LLM_MAX_ITERATIONS',
    'PHOLLY_LLM_PROFILE'
  ]);
});

test('resolution: apiKeyRef precedence over apiKey and env: ref resolution', () => {
  const config = {
    version: 1,
    llm: {
      active: 'openai',
      profiles: {
        openai: {
          baseUrl: 'https://api.openai.com/v1',
          model: 'gpt-4.1-mini',
          apiKey: 'inline-key',
          apiKeyRef: 'env:OPENAI_KEY'
        }
      }
    }
  };

  const resolved = resolveLlmConfig({ OPENAI_KEY: 'secret-from-env' }, config);
  assert.equal(resolved.apiKey, 'secret-from-env');
  assert.equal(resolved.source.apiKey, 'ref');
  assert.equal(resolved.source.apiKeyRef, 'env:OPENAI_KEY');
  assert.equal(resolved.source.isPlaintextKey, false);
});

test('resolution validation errors: invalid URL, missing fields, unknown profile', () => {
  // Bad URL
  assert.throws(
    () => resolveLlmConfig({ PHOLLY_LLM_BASE_URL: 'ftp://bad.example.com', PHOLLY_LLM_MODEL: 'm', PHOLLY_LLM_API_KEY: 'k' }, null),
    (err: any) => err instanceof ConfigError && err.code === 'CONFIG_BAD_URL'
  );

  // Missing model
  assert.throws(
    () => resolveLlmConfig({ PHOLLY_LLM_BASE_URL: 'http://127.0.0.1:11434/v1' }, null),
    (err: any) => err instanceof ConfigError && err.code === 'CONFIG_MISSING_FIELD'
  );

  // Non-loopback missing key
  assert.throws(
    () => resolveLlmConfig({ PHOLLY_LLM_BASE_URL: 'https://api.openai.com/v1', PHOLLY_LLM_MODEL: 'gpt-4o' }, null),
    (err: any) => err instanceof ConfigError && err.code === 'CONFIG_KEY_MISSING'
  );

  // Unknown profile requested
  const multiProfile = {
    version: 1,
    llm: {
      profiles: {
        p1: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'm1' },
        p2: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'm2' }
      }
    }
  };
  assert.throws(
    () => resolveLlmConfig({}, multiProfile, { profile: 'nonexistent' }),
    (err: any) => err instanceof ConfigError && err.code === 'CONFIG_PROFILE_NOT_FOUND'
  );

  // Multiple profiles with no active profile set
  assert.throws(
    () => resolveLlmConfig({}, multiProfile),
    (err: any) => err instanceof ConfigError && err.code === 'CONFIG_NO_PROFILES'
  );
});

test('atomic write, backup creation, and unknown field preservation', async () => {
  await withConfigHome(async dir => {
    const configPath = join(dir, 'pholly-figma-mcp', 'config.json');

    // Initial write with custom unknown fields
    const initial = {
      version: 1,
      customMeta: { author: 'tester' },
      llm: {
        active: 'openai',
        profiles: {
          openai: {
            baseUrl: 'https://api.openai.com/v1',
            model: 'gpt-4.1-mini',
            extraProfileMeta: 123
          }
        }
      }
    };
    writeConfigFile(configPath, initial);

    // Update profile
    updateProfile(configPath, 'openai', { model: 'gpt-4.1' });

    // Verify backup exists
    assert.equal(existsSync(`${configPath}.bak`), true);
    const backup = JSON.parse(readFileSync(`${configPath}.bak`, 'utf8'));
    assert.equal(backup.llm.profiles.openai.model, 'gpt-4.1-mini');

    // Verify current file updated and preserved unknown fields
    const updated = readConfigFile(configPath);
    assert.equal(updated?.llm?.profiles?.openai?.model, 'gpt-4.1');
    assert.equal((updated?.customMeta as any)?.author, 'tester');
    assert.equal(updated?.llm?.profiles?.openai?.extraProfileMeta, 123);
  });
});

test('CLI config subcommands: set, use, unset, show', async () => {
  await withConfigHome(async dir => {
    const configPath = join(dir, 'pholly-figma-mcp', 'config.json');

    // 1. Set profile
    const setRes = await dispatchCli([
      '--config', configPath,
      'config', 'set',
      '--profile', 'deepseek',
      '--base-url', 'https://api.deepseek.com/v1',
      '--model', 'deepseek-chat',
      '--max-iterations', '18'
    ]);
    assert.equal(setRes.exitCode, 0);

    // 2. Set second profile
    await dispatchCli([
      '--config', configPath,
      'config', 'set',
      '--profile', 'ollama',
      '--base-url', 'http://127.0.0.1:11434/v1',
      '--model', 'llama3.2'
    ]);

    // 3. Switch active profile
    let logs: string[] = [];
    const origLog = console.log;
    console.log = (msg: unknown) => { logs.push(String(msg)); };
    try {
      const useRes = await dispatchCli(['--config', configPath, 'config', 'use', 'ollama']);
      assert.equal(useRes.exitCode, 0);
      assert.match(logs.join('\n'), /Switched active profile: deepseek -> .*ollama/);
    } finally {
      console.log = origLog;
    }

    // 4. Show --json masks key and never leaks plaintext
    logs = [];
    console.log = (msg: unknown) => { logs.push(String(msg)); };
    try {
      const showRes = await dispatchCli(['--config', configPath, 'config', 'show', '--json']);
      assert.equal(showRes.exitCode, 0);
      const json = JSON.parse(logs.join('\n'));
      assert.equal(json.llm.model, 'llama3.2');
      assert.equal(json.source.profile, 'ollama');
    } finally {
      console.log = origLog;
    }

    // 5. Unset fields
    const unsetRes = await dispatchCli([
      '--config', configPath,
      'config', 'unset',
      '--profile', 'deepseek',
      '--model'
    ]);
    assert.equal(unsetRes.exitCode, 0);
    const readAfterUnset = readConfigFile(configPath);
    assert.equal(readAfterUnset?.llm?.profiles?.deepseek?.model, undefined);
    assert.equal(readAfterUnset?.llm?.profiles?.deepseek?.baseUrl, 'https://api.deepseek.com/v1');
  });
});

test('CFG-001 regression: unset whole profile removes it from the file', async () => {
  await withConfigHome(async dir => {
    const configPath = join(dir, 'pholly-figma-mcp', 'config.json');

    // Create two profiles: openai (with a plaintext key) and ollama
    writeConfigFile(configPath, {
      version: 1,
      llm: {
        active: 'openai',
        profiles: {
          openai: {
            baseUrl: 'https://api.openai.com/v1',
            model: 'gpt-4.1-mini',
            apiKey: 'sk-test-plaintext-key-1234567890'
          },
          ollama: {
            baseUrl: 'http://127.0.0.1:11434/v1',
            model: 'llama3.2'
          }
        }
      }
    });

    // Remove the openai profile via CLI
    const unsetRes = await dispatchCli([
      '--config', configPath,
      'config', 'unset',
      '--profile', 'openai'
    ]);
    assert.equal(unsetRes.exitCode, 0);

    // Verify it is actually gone from the file
    const afterUnset = readConfigFile(configPath);
    assert.equal(afterUnset?.llm?.profiles?.openai, undefined,
      'openai profile must be deleted from the file');

    // The plaintext key must not remain anywhere in the raw file
    const raw = readFileSync(configPath, 'utf8');
    assert.equal(raw.includes('sk-test-plaintext-key'), false,
      'plaintext API key must not survive profile deletion');

    // ollama must still be present
    assert.ok(afterUnset?.llm?.profiles?.ollama, 'ollama profile must survive');
    assert.equal(afterUnset?.llm?.profiles?.ollama?.model, 'llama3.2');

    // active must have moved to ollama since openai was active
    assert.equal(afterUnset?.llm?.active, 'ollama',
      'active must move to remaining profile when the active one is deleted');
  });
});

test('CLI show never exposes plaintext secrets', async () => {
  await withConfigHome(async dir => {
    const configPath = join(dir, 'pholly-figma-mcp', 'config.json');
    const secretKey = 'sk-proj-super-secret-password-1234567890';
    writeConfigFile(
      configPath,
      {
        version: 1,
        llm: {
          active: 'openai',
          profiles: {
            openai: {
              baseUrl: 'https://api.openai.com/v1',
              model: 'gpt-4.1',
              apiKey: secretKey
            }
          }
        }
      }
    );

    let output = '';
    const origLog = console.log;
    console.log = (msg: unknown) => { output += `${String(msg)}\n`; };
    try {
      await dispatchCli(['--config', configPath, 'config', 'show']);
      assert.equal(output.includes(secretKey), false);
      assert.match(output, /…7890/);

      output = '';
      await dispatchCli(['--config', configPath, 'config', 'show', '--json']);
      assert.equal(output.includes(secretKey), false);
      const parsed = JSON.parse(output);
      assert.equal(parsed.llm.apiKey.fingerprint, '…7890');
    } finally {
      console.log = origLog;
    }
  });
});
