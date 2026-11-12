import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export async function withConfigHome<T>(run: (dir: string) => T | Promise<T>): Promise<T> {
  const previous = process.env.XDG_CONFIG_HOME;
  const dir = mkdtempSync(join(tmpdir(), 'pholly-config-'));
  process.env.XDG_CONFIG_HOME = dir;
  try {
    return await run(dir);
  } finally {
    if (previous === undefined) {
      delete process.env.XDG_CONFIG_HOME;
    } else {
      process.env.XDG_CONFIG_HOME = previous;
    }
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function withFakeFetch<T>(
  handler: (url: string | URL | Request, init?: RequestInit) => Promise<Response> | Response,
  run: () => Promise<T> | T
): Promise<T> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = handler as typeof fetch;
  try {
    return await run();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

export interface FakeKeychain {
  getSecret(service: string, account: string): Promise<string | null>;
  setSecret(service: string, account: string, password: string): Promise<void>;
  deleteSecret(service: string, account: string): Promise<boolean>;
  clear(): void;
  entries(): Map<string, string>;
}

export function createFakeKeychain(): FakeKeychain {
  const store = new Map<string, string>();
  const keyFor = (service: string, account: string) => `${service}:${account}`;

  return {
    async getSecret(service: string, account: string): Promise<string | null> {
      return store.get(keyFor(service, account)) ?? null;
    },
    async setSecret(service: string, account: string, password: string): Promise<void> {
      store.set(keyFor(service, account), password);
    },
    async deleteSecret(service: string, account: string): Promise<boolean> {
      return store.delete(keyFor(service, account));
    },
    clear(): void {
      store.clear();
    },
    entries(): Map<string, string> {
      return new Map(store);
    }
  };
}
