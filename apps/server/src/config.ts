import { chmodSync, existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { restrictToOwner } from './owner-only.js';

export interface LlmConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  maxIterations: number;
}

export const DEFAULT_MAX_ITERATIONS = 24;

export function configDir(): string {
  const base = process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
  return join(base, 'pholly-figma-mcp');
}

export function configFilePath(): string {
  return join(configDir(), 'config.json');
}

function readLlmSection(): Record<string, unknown> {
  const file = configFilePath();
  if (!existsSync(file)) return {};
  try { chmodSync(file, 0o600); } catch { /* best effort */ }
  restrictToOwner(file);
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { llm?: unknown };
    return parsed && typeof parsed.llm === 'object' && parsed.llm ? parsed.llm as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function configuredString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function parseIterations(value: unknown): number {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isInteger(parsed)) return DEFAULT_MAX_ITERATIONS;
  return Math.max(1, Math.min(40, parsed));
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function isLoopback(value: string): boolean {
  try {
    const hostname = new URL(value).hostname.replace(/^\[|\]$/g, '').toLowerCase();
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';
  } catch {
    return false;
  }
}

/**
 * Environment values override config.json. A key is optional for loopback
 * providers such as Ollama or LM Studio, which normally ignore auth.
 */
export function loadLlmConfig(env: NodeJS.ProcessEnv = process.env): LlmConfig | null {
  const file = readLlmSection();
  const baseUrl = configuredString(env.PHOLLY_LLM_BASE_URL) ?? configuredString(file.baseUrl);
  const apiKey = configuredString(env.PHOLLY_LLM_API_KEY) ?? configuredString(file.apiKey) ?? '';
  const model = configuredString(env.PHOLLY_LLM_MODEL) ?? configuredString(file.model);
  if (!baseUrl || !isHttpUrl(baseUrl) || !model) return null;
  if (!apiKey && !isLoopback(baseUrl)) return null;
  return {
    baseUrl: baseUrl.replace(/\/+$/, ''),
    apiKey,
    model,
    maxIterations: parseIterations(env.PHOLLY_LLM_MAX_ITERATIONS ?? file.maxIterations)
  };
}
