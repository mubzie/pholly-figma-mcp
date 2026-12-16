import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { configDir } from '../paths.js';
import { restrictToOwner } from '../owner-only.js';
import { ConfigError } from './errors.js';
import { validateProfileName } from './schema.js';
import type { ResolvedLlmConfig } from './resolve.js';

export interface KeychainAdapter {
  isAvailable(): Promise<boolean>;
  getSecret(service: string, account: string): Promise<string | null>;
  setSecret(service: string, account: string, password: string): Promise<void>;
  deleteSecret(service: string, account: string): Promise<boolean>;
}

// Built-in lazy keychain adapter trying @napi-rs/keyring or keytar if present
export class SystemKeychainAdapter implements KeychainAdapter {
  private mod: any = null;
  private modType: '@napi-rs/keyring' | 'keytar' | 'none' = 'none';
  private checked = false;

  private async load(): Promise<void> {
    if (this.checked) return;
    this.checked = true;
    try {
      // @ts-ignore
      this.mod = await import('@napi-rs/keyring');
      this.modType = '@napi-rs/keyring';
      return;
    } catch {
      /* try loading platform binary directly if wrapper is missing */
    }

    try {
      const { createRequire } = await import('node:module');
      const req = createRequire(import.meta.url);
      const candidates = [
        `@napi-rs/keyring-${process.platform}-${process.arch}`,
        `@napi-rs/keyring-${process.platform}-${process.arch}-gnu`,
        `@napi-rs/keyring-${process.platform}-${process.arch}-musl`,
        `@napi-rs/keyring-${process.platform}-${process.arch}-msvc`
      ];
      for (const candidate of candidates) {
        try {
          const mod = req(candidate);
          if (mod && typeof mod.Entry === 'function') {
            this.mod = mod;
            this.modType = '@napi-rs/keyring';
            return;
          }
        } catch {
          /* try next candidate */
        }
      }
    } catch {
      /* try keytar next */
    }

    try {
      // @ts-ignore
      this.mod = await import('keytar');
      this.modType = 'keytar';
    } catch {
      this.modType = 'none';
    }
  }

  async isAvailable(): Promise<boolean> {
    await this.load();
    return this.modType !== 'none';
  }

  async getSecret(service: string, account: string): Promise<string | null> {
    await this.load();
    if (this.modType === '@napi-rs/keyring') {
      try {
        if (typeof this.mod.Entry === 'function') {
          const entry = new this.mod.Entry(service, account);
          return entry.getPassword() ?? null;
        }
        return this.mod.getPassword(service, account) ?? null;
      } catch {
        return null;
      }
    }
    if (this.modType === 'keytar') {
      try {
        return await this.mod.getPassword(service, account) ?? null;
      } catch {
        return null;
      }
    }
    return null;
  }

  async setSecret(service: string, account: string, password: string): Promise<void> {
    await this.load();
    if (this.modType === '@napi-rs/keyring') {
      if (typeof this.mod.Entry === 'function') {
        const entry = new this.mod.Entry(service, account);
        entry.setPassword(password);
        return;
      }
      this.mod.setPassword(service, account, password);
      return;
    }
    if (this.modType === 'keytar') {
      await this.mod.setPassword(service, account, password);
      return;
    }
    throw new ConfigError('CONFIG_KEY_UNAVAILABLE', 'OS keychain native module is not available');
  }

  async deleteSecret(service: string, account: string): Promise<boolean> {
    await this.load();
    if (this.modType === '@napi-rs/keyring') {
      try {
        if (typeof this.mod.Entry === 'function') {
          const entry = new this.mod.Entry(service, account);
          return entry.deletePassword();
        }
        return this.mod.deletePassword(service, account);
      } catch {
        return false;
      }
    }
    if (this.modType === 'keytar') {
      try {
        return await this.mod.deletePassword(service, account);
      } catch {
        return false;
      }
    }
    return false;
  }
}

let activeKeychainAdapter: KeychainAdapter = new SystemKeychainAdapter();

export function setKeychainAdapter(adapter: KeychainAdapter): void {
  activeKeychainAdapter = adapter;
}

export function getKeychainAdapter(): KeychainAdapter {
  return activeKeychainAdapter;
}

export function expandTilde(path: string): string {
  if (path.startsWith('~/') || path === '~') {
    return join(homedir(), path.slice(1));
  }
  return path;
}

export function defaultSecretsDir(): string {
  return join(configDir(), 'secrets');
}

export async function resolveSecretRef(
  ref: string,
  env: NodeJS.ProcessEnv = process.env,
  adapter: KeychainAdapter = activeKeychainAdapter
): Promise<string> {
  if (!ref || typeof ref !== 'string') {
    throw new ConfigError('CONFIG_MISSING_FIELD', 'Secret reference cannot be empty');
  }

  const trimmed = ref.trim();

  // 1. env:NAME
  if (trimmed.startsWith('env:')) {
    const varName = trimmed.slice('env:'.length).trim();
    if (!varName) {
      throw new ConfigError('CONFIG_MISSING_FIELD', `Invalid env secret ref: "${trimmed}"`);
    }
    const val = env[varName];
    if (!val || !val.trim()) {
      throw new ConfigError('CONFIG_KEY_MISSING', `Secret reference "${trimmed}" failed: environment variable "${varName}" is not set or empty`);
    }
    return val.trim();
  }

  // 2. file:/path
  if (trimmed.startsWith('file:')) {
    const rawPath = trimmed.slice('file:'.length).trim();
    if (!rawPath) {
      throw new ConfigError('CONFIG_MISSING_FIELD', `Invalid file secret ref: "${trimmed}"`);
    }
    const expanded = resolve(expandTilde(rawPath));
    if (!existsSync(expanded)) {
      throw new ConfigError('CONFIG_KEY_MISSING', `Secret reference "${trimmed}" failed: file "${expanded}" not found`);
    }

    const secretsDir = defaultSecretsDir();
    if (!existsSync(secretsDir)) {
      throw new ConfigError(
        'CONFIG_FILE_ERROR',
        `Secret reference "${trimmed}" failed: file "${expanded}" resolves outside secrets directory "${secretsDir}"`
      );
    }

    let realFile: string;
    let realSecretsDir: string;
    try {
      realSecretsDir = realpathSync(secretsDir);
      realFile = realpathSync(expanded);
    } catch (err: any) {
      throw new ConfigError('CONFIG_FILE_ERROR', `Secret reference "${trimmed}" failed to resolve path: ${err.message}`);
    }

    const rel = relative(realSecretsDir, realFile);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
      throw new ConfigError(
        'CONFIG_FILE_ERROR',
        `Secret reference "${trimmed}" failed: file "${expanded}" resolves outside secrets directory "${secretsDir}"`
      );
    }

    let stat;
    try {
      stat = statSync(realFile);
    } catch (err: any) {
      throw new ConfigError('CONFIG_FILE_ERROR', `Secret reference "${trimmed}" failed to stat file "${expanded}": ${err.message}`);
    }

    if (!stat.isFile()) {
      throw new ConfigError('CONFIG_FILE_ERROR', `Secret reference "${trimmed}" failed: "${expanded}" is not a regular file`);
    }

    if (process.platform !== 'win32') {
      const mode = stat.mode & 0o777;
      if (mode !== 0o600) {
        throw new ConfigError(
          'CONFIG_FILE_ERROR',
          `Secret reference "${trimmed}" failed: file "${expanded}" mode must be 0600, got 0${mode.toString(8)}`
        );
      }
    }

    try {
      const content = readFileSync(realFile, 'utf8').replace(/[\r\n]+$/, '');
      if (!content.trim()) {
        throw new ConfigError('CONFIG_KEY_MISSING', `Secret reference "${trimmed}" failed: file "${expanded}" is empty`);
      }
      return content.trim();
    } catch (err: any) {
      if (err instanceof ConfigError) throw err;
      throw new ConfigError('CONFIG_FILE_ERROR', `Secret reference "${trimmed}" failed: ${err.message}`);
    }
  }

  // 3. keychain:<profile> or keychain:<service>/<account>
  if (trimmed.startsWith('keychain:')) {
    const target = trimmed.slice('keychain:'.length).trim();
    if (!target) {
      throw new ConfigError('CONFIG_MISSING_FIELD', `Invalid keychain secret ref: "${trimmed}"`);
    }
    let service = 'pholly-figma-mcp';
    let account = target;
    if (target.includes('/')) {
      const slash = target.indexOf('/');
      service = target.slice(0, slash);
      account = target.slice(slash + 1);
    }

    const available = await adapter.isAvailable();
    if (!available) {
      throw new ConfigError(
        'CONFIG_KEY_UNAVAILABLE',
        `Secret reference "${trimmed}" failed: OS keychain is not available on this system.`
      );
    }

    const key = await adapter.getSecret(service, account);
    if (!key || !key.trim()) {
      throw new ConfigError(
        'CONFIG_KEY_MISSING',
        `Secret reference "${trimmed}" not found in OS keychain (service: ${service}, account: ${account})`
      );
    }
    return key.trim();
  }

  throw new ConfigError('CONFIG_MISSING_FIELD', `Unknown secret reference format "${trimmed}". Supported refs: env:NAME, file:/path, keychain:<account>`);
}

/**
 * Stores a key for a profile using keychain, or falls back to a restricted file.
 */
export async function storeProfileKey(
  profileName: string,
  key: string,
  adapter: KeychainAdapter = activeKeychainAdapter
): Promise<{ ref: string; isKeychain: boolean; fallbackPath?: string }> {
  validateProfileName(profileName);
  const service = 'pholly-figma-mcp';
  const available = await adapter.isAvailable();

  if (available) {
    try {
      await adapter.setSecret(service, profileName, key);
      return { ref: `keychain:${profileName}`, isKeychain: true };
    } catch {
      /* fallback to restricted file if keychain set fails */
    }
  }

  // Fallback to restricted file
  const secretsDir = defaultSecretsDir();
  mkdirSync(secretsDir, { recursive: true, mode: 0o700 });
  try { chmodSync(secretsDir, 0o700); } catch {}
  restrictToOwner(secretsDir);

  const keyPath = join(secretsDir, `${profileName}.key`);
  writeFileSync(keyPath, `${key}\n`, { mode: 0o600 });
  try { chmodSync(keyPath, 0o600); } catch {}
  restrictToOwner(keyPath);

  return { ref: `file:${keyPath}`, isKeychain: false, fallbackPath: keyPath };
}

/**
 * Removes a stored key from keychain or fallback file.
 */
export async function removeProfileKey(
  profileName: string,
  ref?: string,
  adapter: KeychainAdapter = activeKeychainAdapter
): Promise<void> {
  validateProfileName(profileName);
  const service = 'pholly-figma-mcp';
  if (ref && ref.startsWith('keychain:')) {
    const target = ref.slice('keychain:'.length).trim();
    let svc = service;
    let acct = target;
    if (target.includes('/')) {
      const slash = target.indexOf('/');
      svc = target.slice(0, slash);
      acct = target.slice(slash + 1);
    }
    try {
      await adapter.deleteSecret(svc, acct);
    } catch {}
  } else if (ref && ref.startsWith('file:')) {
    const rawPath = ref.slice('file:'.length).trim();
    const resolvedPath = resolve(expandTilde(rawPath));
    try {
      const secretsDir = defaultSecretsDir();
      if (existsSync(secretsDir) && existsSync(resolvedPath)) {
        const realSecretsDir = realpathSync(secretsDir);
        const realFile = realpathSync(resolvedPath);
        const rel = relative(realSecretsDir, realFile);
        if (rel && !rel.startsWith('..') && !isAbsolute(rel)) {
          unlinkSync(realFile);
        }
      }
    } catch {}
  } else {
    // Try both
    try { await adapter.deleteSecret(service, profileName); } catch {}
    const fallbackPath = join(defaultSecretsDir(), `${profileName}.key`);
    try {
      if (existsSync(fallbackPath)) unlinkSync(fallbackPath);
    } catch {}
  }
}

/**
 * Lazily resolves the actual API key right before making a provider call.
 */
export async function resolveEffectiveApiKey(
  config: ResolvedLlmConfig,
  env: NodeJS.ProcessEnv = process.env,
  adapter: KeychainAdapter = activeKeychainAdapter
): Promise<string> {
  if (config.apiKey) return config.apiKey;
  if (config.source.apiKeyRef) {
    return resolveSecretRef(config.source.apiKeyRef, env, adapter);
  }
  return '';
}
