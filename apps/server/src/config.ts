import { configDir, configFilePath } from './paths.js';
import { readConfigFile } from './config/store.js';
import { resolveLlmConfig } from './config/resolve.js';
import { DEFAULT_MAX_ITERATIONS } from './config/schema.js';

export interface LlmConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  maxIterations: number;
}

export { configDir, configFilePath, DEFAULT_MAX_ITERATIONS };

/**
 * Loads LLM config by resolving env overrides and config.json.
 * Returns null if required configuration is missing or invalid.
 */
export function loadLlmConfig(env: NodeJS.ProcessEnv = process.env): LlmConfig | null {
  try {
    const config = readConfigFile();
    const resolved = resolveLlmConfig(env, config);
    return {
      baseUrl: resolved.baseUrl,
      apiKey: resolved.apiKey,
      model: resolved.model,
      maxIterations: resolved.maxIterations
    };
  } catch {
    return null;
  }
}
