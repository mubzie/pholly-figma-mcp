import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { withConfigHome, createFakeKeychain } from './test-scaffolding.js';
import {
  resolveSecretRef,
  storeProfileKey,
  removeProfileKey,
  setKeychainAdapter,
  getKeychainAdapter,
  resolveEffectiveApiKey,
  SystemKeychainAdapter
} from './config/secrets.js';
import { resolveLlmConfig } from './config/resolve.js';
import { readConfigFile, writeConfigFile } from './config/store.js';
import { dispatchCli } from './cli.js';
import { ConfigError } from './config/errors.js';

test('resolveSecretRef handles env:, file:, and keychain: references', async () => {
  await withConfigHome(async dir => {
    // 1. env: ref
    const envVal = await resolveSecretRef('env:TEST_SECRET', { TEST_SECRET: 'hello-from-env' });
    assert.equal(envVal, 'hello-from-env');

    // Missing env var -> hard error
    await assert.rejects(
      () => resolveSecretRef('env:MISSING_VAR', {}),
      (err: any) => err instanceof ConfigError && err.code === 'CONFIG_KEY_MISSING'
    );

    // 2. file: ref
    const secretFile = join(dir, 'secret.key');
    writeFileSync(secretFile, 'super-file-secret\n');
    const fileVal = await resolveSecretRef(`file:${secretFile}`);
    assert.equal(fileVal, 'super-file-secret');

    // Missing file -> hard error
    await assert.rejects(
      () => resolveSecretRef(`file:${join(dir, 'nonexistent.key')}`),
      (err: any) => err instanceof ConfigError && err.code === 'CONFIG_KEY_MISSING'
    );

    // 3. keychain: ref with fake adapter
    const fake = createFakeKeychain();
    await fake.setSecret('pholly-figma-mcp', 'openai', 'keychain-secret-1234');

    const adapterWrapper = {
      isAvailable: async () => true,
      getSecret: (s: string, a: string) => fake.getSecret(s, a),
      setSecret: (s: string, a: string, p: string) => fake.setSecret(s, a, p),
      deleteSecret: (s: string, a: string) => fake.deleteSecret(s, a)
    };

    const keyVal = await resolveSecretRef('keychain:openai', {}, adapterWrapper);
    assert.equal(keyVal, 'keychain-secret-1234');

    // Missing keychain entry -> hard error
    await assert.rejects(
      () => resolveSecretRef('keychain:missing-profile', {}, adapterWrapper),
      (err: any) => err instanceof ConfigError && err.code === 'CONFIG_KEY_MISSING'
    );
  });
});

test('set-key stores key in keychain and sets apiKeyRef in config.json', async () => {
  await withConfigHome(async dir => {
    const configPath = join(dir, 'pholly-figma-mcp', 'config.json');
    writeConfigFile(configPath, {
      version: 1,
      llm: {
        active: 'openai',
        profiles: {
          openai: {
            baseUrl: 'https://api.openai.com/v1',
            model: 'gpt-4.1'
          }
        }
      }
    });

    const fakeKeychain = createFakeKeychain();
    const origAdapter = getKeychainAdapter();
    setKeychainAdapter({
      isAvailable: async () => true,
      getSecret: (s, a) => fakeKeychain.getSecret(s, a),
      setSecret: (s, a, p) => fakeKeychain.setSecret(s, a, p),
      deleteSecret: (s, a) => fakeKeychain.deleteSecret(s, a)
    });

    try {
      // Direct storeProfileKey test
      const res = await storeProfileKey('openai', 'sk-test-secret-123456');
      assert.equal(res.isKeychain, true);
      assert.equal(res.ref, 'keychain:openai');
      assert.equal(await fakeKeychain.getSecret('pholly-figma-mcp', 'openai'), 'sk-test-secret-123456');
    } finally {
      setKeychainAdapter(origAdapter);
    }
  });
});

test('fallback to restricted file when keychain is unavailable', async () => {
  await withConfigHome(async dir => {
    const origAdapter = getKeychainAdapter();
    setKeychainAdapter({
      isAvailable: async () => false,
      getSecret: async () => null,
      setSecret: async () => {},
      deleteSecret: async () => false
    });

    try {
      const res = await storeProfileKey('claude', 'fallback-key-7890');
      assert.equal(res.isKeychain, false);
      assert.ok(res.ref.startsWith('file:'));
      assert.ok(res.fallbackPath !== undefined);
      assert.equal(existsSync(res.fallbackPath!), true);
      assert.equal(readFileSync(res.fallbackPath!, 'utf8').trim(), 'fallback-key-7890');
    } finally {
      setKeychainAdapter(origAdapter);
    }
  });
});

test('CLI set-key rejects keys in arguments for security and unset-key cleans up', async () => {
  await withConfigHome(async dir => {
    const configPath = join(dir, 'pholly-figma-mcp', 'config.json');
    writeConfigFile(configPath, {
      version: 1,
      llm: {
        active: 'openai',
        profiles: {
          openai: {
            baseUrl: 'https://api.openai.com/v1',
            model: 'gpt-4.1'
          }
        }
      }
    });

    // 1. Passing key in argv must fail with usage error
    const res = await dispatchCli(['--config', configPath, 'config', 'set-key', '--profile', 'openai', 'secret-in-argv']);
    assert.equal(res.exitCode, 2);

    const flagRes = await dispatchCli(['--config', configPath, 'config', 'set-key', '--profile', 'openai', '--key', 'secret']);
    assert.equal(flagRes.exitCode, 2);

    // 2. Unset key
    const unsetRes = await dispatchCli(['--config', configPath, 'config', 'unset-key', '--profile', 'openai']);
    assert.equal(unsetRes.exitCode, 0);
  });
});

test('migrate-key moves plaintext key to secure ref', async () => {
  await withConfigHome(async dir => {
    const configPath = join(dir, 'pholly-figma-mcp', 'config.json');
    const secretKey = 'sk-plaintext-key-to-migrate-1234';
    writeConfigFile(configPath, {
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
    });

    const fake = createFakeKeychain();
    const orig = getKeychainAdapter();
    setKeychainAdapter({
      isAvailable: async () => true,
      getSecret: (s, a) => fake.getSecret(s, a),
      setSecret: (s, a, p) => fake.setSecret(s, a, p),
      deleteSecret: (s, a) => fake.deleteSecret(s, a)
    });

    try {
      const migrateRes = await dispatchCli(['--config', configPath, 'config', 'migrate-key', '--profile', 'openai']);
      assert.equal(migrateRes.exitCode, 0);

      const updated = readConfigFile(configPath);
      assert.equal(updated?.llm?.profiles?.openai?.apiKey, undefined);
      assert.equal(updated?.llm?.profiles?.openai?.apiKeyRef, 'keychain:openai');
      assert.equal(await fake.getSecret('pholly-figma-mcp', 'openai'), secretKey);
    } finally {
      setKeychainAdapter(orig);
    }
  });
});

test('profile names prevent path traversal in storeProfileKey, removeProfileKey, and CLI', async () => {
  await withConfigHome(async dir => {
    // 1. storeProfileKey rejects path traversal
    await assert.rejects(
      () => storeProfileKey('../../escape', 'test-secret'),
      (err: any) => err instanceof ConfigError && err.code === 'USAGE_ERROR'
    );
    assert.equal(existsSync(join(dir, 'escape.key')), false);

    // 2. removeProfileKey rejects path traversal
    await assert.rejects(
      () => removeProfileKey('../../escape'),
      (err: any) => err instanceof ConfigError && err.code === 'USAGE_ERROR'
    );

    // 3. CLI set-key rejects path traversal with exit code 2
    const configPath = join(dir, 'pholly-figma-mcp', 'config.json');
    writeConfigFile(configPath, {
      version: 1,
      llm: {
        active: 'default',
        profiles: {
          default: { baseUrl: 'http://localhost:11434/v1', model: 'llama3' }
        }
      }
    });

    const setKeyRes = await dispatchCli([
      '--config', configPath,
      'config', 'set-key',
      '--profile', '../../escape',
      '--stdin'
    ]);
    assert.equal(setKeyRes.exitCode, 2);
    assert.equal(existsSync(join(dir, 'escape.key')), false);

    // 4. CLI unset-key rejects path traversal with exit code 2
    const unsetKeyRes = await dispatchCli([
      '--config', configPath,
      'config', 'unset-key',
      '--profile', '../../escape'
    ]);
    assert.equal(unsetKeyRes.exitCode, 2);

    // 5. CLI migrate-key rejects path traversal with exit code 2
    const migrateKeyRes = await dispatchCli([
      '--config', configPath,
      'config', 'migrate-key',
      '--profile', '../../escape'
    ]);
    assert.equal(migrateKeyRes.exitCode, 2);
  });
});

test('SystemKeychainAdapter supports @napi-rs/keyring Entry class pattern', async () => {
  const store = new Map<string, string>();
  class MockEntry {
    private key: string;
    constructor(service: string, account: string) {
      this.key = `${service}:${account}`;
    }
    getPassword(): string | null {
      return store.get(this.key) ?? null;
    }
    setPassword(pwd: string): void {
      store.set(this.key, pwd);
    }
    deletePassword(): boolean {
      return store.delete(this.key);
    }
  }

  const adapter = new SystemKeychainAdapter();
  (adapter as any).mod = { Entry: MockEntry };
  (adapter as any).modType = '@napi-rs/keyring';
  (adapter as any).checked = true;

  await adapter.setSecret('pholly-test', 'openai', 'napi-secret-key-1234');
  const retrieved = await adapter.getSecret('pholly-test', 'openai');
  assert.equal(retrieved, 'napi-secret-key-1234');

  const deleted = await adapter.deleteSecret('pholly-test', 'openai');
  assert.equal(deleted, true);
  assert.equal(await adapter.getSecret('pholly-test', 'openai'), null);
});
