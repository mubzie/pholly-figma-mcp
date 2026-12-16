import { ConfigError } from './errors.js';

export interface LlmProfileConfig {
  baseUrl?: string;
  model?: string;
  apiKey?: string;
  apiKeyRef?: string;
  maxIterations?: number;
  [key: string]: unknown;
}

export interface LlmConfigSection {
  active?: string;
  maxIterations?: number;
  profiles?: Record<string, LlmProfileConfig>;
  // Legacy fields
  baseUrl?: string;
  model?: string;
  apiKey?: string;
  [key: string]: unknown;
}

export interface ConfigFile {
  version?: number;
  llm?: LlmConfigSection;
  [key: string]: unknown;
}

export const DEFAULT_MAX_ITERATIONS = 24;

export function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

export function isLoopback(value: string): boolean {
  try {
    const hostname = new URL(value).hostname.replace(/^\[|\]$/g, '').toLowerCase();
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';
  } catch {
    return false;
  }
}

export function parseIterations(value: unknown): number {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isInteger(parsed)) return DEFAULT_MAX_ITERATIONS;
  return Math.max(1, Math.min(40, parsed));
}

export function validateBaseUrl(url: string, context = 'baseUrl'): string {
  if (!url || typeof url !== 'string') {
    throw new ConfigError('CONFIG_MISSING_FIELD', `${context} is required`);
  }
  const trimmed = url.trim().replace(/\/+$/, '');
  if (!isHttpUrl(trimmed)) {
    throw new ConfigError('CONFIG_BAD_URL', `${context} must be an http:// or https:// URL (got "${url}")`);
  }
  return trimmed;
}

export function validateModel(model: string, context = 'model'): string {
  if (!model || typeof model !== 'string' || !model.trim()) {
    throw new ConfigError('CONFIG_MISSING_FIELD', `${context} is required`);
  }
  return model.trim();
}

export function validateProfileName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed || !/^[a-zA-Z0-9_-]+$/.test(trimmed)) {
    throw new ConfigError('USAGE_ERROR', `Profile name must contain only letters, numbers, underscores, and hyphens (got "${name}")`);
  }
  return trimmed;
}

export function validateConfigFile(data: unknown): ConfigFile {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new ConfigError('CONFIG_INVALID_JSON', 'Config file content must be a JSON object');
  }

  const raw = data as Record<string, unknown>;
  if (raw.version !== undefined && typeof raw.version !== 'number') {
    throw new ConfigError('CONFIG_INVALID_JSON', 'Config "version" must be a number');
  }

  if (raw.llm !== undefined && (typeof raw.llm !== 'object' || Array.isArray(raw.llm) || raw.llm === null)) {
    throw new ConfigError('CONFIG_INVALID_JSON', 'Config "llm" section must be an object');
  }

  const llm = raw.llm as LlmConfigSection | undefined;
  if (llm?.profiles !== undefined) {
    if (typeof llm.profiles !== 'object' || Array.isArray(llm.profiles) || llm.profiles === null) {
      throw new ConfigError('CONFIG_INVALID_JSON', 'Config "llm.profiles" must be an object');
    }
  }

  return raw as ConfigFile;
}
