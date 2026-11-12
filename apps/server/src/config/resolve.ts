import { ConfigError } from './errors.js';
import {
  type ConfigFile,
  type LlmProfileConfig,
  DEFAULT_MAX_ITERATIONS,
  isLoopback,
  parseIterations,
  validateBaseUrl,
  validateModel
} from './schema.js';

export interface ResolveOptions {
  profile?: string;
  configFilePath?: string;
}

export interface ResolvedLlmConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  maxIterations: number;
  activeProfile: string;
  source: {
    baseUrl: 'env' | 'profile' | 'legacy';
    model: 'env' | 'profile' | 'legacy';
    apiKey: 'env' | 'ref' | 'inline' | 'none';
    apiKeyRef?: string;
    maxIterations: 'env' | 'profile' | 'global' | 'legacy' | 'default';
    envOverrides: string[];
    isPlaintextKey: boolean;
  };
}

function trimmedString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export function resolveLlmConfig(
  env: NodeJS.ProcessEnv = process.env,
  config: ConfigFile | null = null,
  options: ResolveOptions = {}
): ResolvedLlmConfig {
  const envOverrides: string[] = [];
  if (env.PHOLLY_LLM_BASE_URL) envOverrides.push('PHOLLY_LLM_BASE_URL');
  if (env.PHOLLY_LLM_MODEL) envOverrides.push('PHOLLY_LLM_MODEL');
  if (env.PHOLLY_LLM_API_KEY) envOverrides.push('PHOLLY_LLM_API_KEY');
  if (env.PHOLLY_LLM_MAX_ITERATIONS) envOverrides.push('PHOLLY_LLM_MAX_ITERATIONS');
  if (env.PHOLLY_LLM_PROFILE) envOverrides.push('PHOLLY_LLM_PROFILE');

  const llm = config?.llm;
  const profiles = llm?.profiles;
  const hasProfiles = Boolean(profiles && Object.keys(profiles).length > 0);

  // Determine active profile
  let selectedProfile = options.profile ?? trimmedString(env.PHOLLY_LLM_PROFILE) ?? trimmedString(llm?.active);

  if (!selectedProfile) {
    if (hasProfiles && profiles) {
      const profileNames = Object.keys(profiles);
      if (profileNames.length === 1) {
        selectedProfile = profileNames[0];
      } else {
        throw new ConfigError(
          'CONFIG_NO_PROFILES',
          `Multiple profiles found (${profileNames.join(', ')}), but no active profile is set. Use "pholly-figma-mcp config use <profile>"`
        );
      }
    } else {
      selectedProfile = 'default';
    }
  }

  let profileData: LlmProfileConfig = {};
  let isProfileSource = false;
  if (profiles && selectedProfile in profiles) {
    profileData = profiles[selectedProfile] ?? {};
    isProfileSource = true;
  } else if (hasProfiles) {
    const available = Object.keys(profiles ?? {}).join(', ');
    throw new ConfigError(
      'CONFIG_PROFILE_NOT_FOUND',
      `Profile "${selectedProfile}" not found in config. Available profiles: ${available}`
    );
  }

  // Base URL
  let baseUrl: string | undefined;
  let baseUrlSource: 'env' | 'profile' | 'legacy' = 'legacy';
  if (trimmedString(env.PHOLLY_LLM_BASE_URL)) {
    baseUrl = trimmedString(env.PHOLLY_LLM_BASE_URL);
    baseUrlSource = 'env';
  } else if (trimmedString(profileData.baseUrl)) {
    baseUrl = trimmedString(profileData.baseUrl);
    baseUrlSource = isProfileSource ? 'profile' : 'legacy';
  } else if (trimmedString(llm?.baseUrl)) {
    baseUrl = trimmedString(llm?.baseUrl);
    baseUrlSource = 'legacy';
  }

  if (!baseUrl) {
    throw new ConfigError('CONFIG_MISSING_FIELD', 'Provider baseUrl is required (set PHOLLY_LLM_BASE_URL or configure baseUrl in config.json)');
  }
  const validatedBaseUrl = validateBaseUrl(baseUrl, 'baseUrl');

  // Model
  let model: string | undefined;
  let modelSource: 'env' | 'profile' | 'legacy' = 'legacy';
  if (trimmedString(env.PHOLLY_LLM_MODEL)) {
    model = trimmedString(env.PHOLLY_LLM_MODEL);
    modelSource = 'env';
  } else if (trimmedString(profileData.model)) {
    model = trimmedString(profileData.model);
    modelSource = isProfileSource ? 'profile' : 'legacy';
  } else if (trimmedString(llm?.model)) {
    model = trimmedString(llm?.model);
    modelSource = 'legacy';
  }

  if (!model) {
    throw new ConfigError('CONFIG_MISSING_FIELD', 'Provider model is required (set PHOLLY_LLM_MODEL or configure model in config.json)');
  }
  const validatedModel = validateModel(model, 'model');

  // Max iterations
  let maxIterations: number;
  let maxIterationsSource: 'env' | 'profile' | 'global' | 'legacy' | 'default';
  if (env.PHOLLY_LLM_MAX_ITERATIONS !== undefined) {
    maxIterations = parseIterations(env.PHOLLY_LLM_MAX_ITERATIONS);
    maxIterationsSource = 'env';
  } else if (profileData.maxIterations !== undefined) {
    maxIterations = parseIterations(profileData.maxIterations);
    maxIterationsSource = isProfileSource ? 'profile' : 'legacy';
  } else if (llm?.maxIterations !== undefined) {
    maxIterations = parseIterations(llm.maxIterations);
    maxIterationsSource = hasProfiles ? 'global' : 'legacy';
  } else {
    maxIterations = DEFAULT_MAX_ITERATIONS;
    maxIterationsSource = 'default';
  }

  // API Key & Key Ref
  let apiKey = '';
  let apiKeyRef: string | undefined;
  let apiKeySource: 'env' | 'ref' | 'inline' | 'none' = 'none';
  let isPlaintextKey = false;

  if (trimmedString(env.PHOLLY_LLM_API_KEY)) {
    apiKey = trimmedString(env.PHOLLY_LLM_API_KEY)!;
    apiKeySource = 'env';
    isPlaintextKey = true;
  } else if (trimmedString(profileData.apiKeyRef)) {
    apiKeyRef = trimmedString(profileData.apiKeyRef);
    apiKeySource = 'ref';
    isPlaintextKey = false;
    // In Phase 1/4, ref resolution:
    if (apiKeyRef?.startsWith('env:')) {
      const varName = apiKeyRef.slice('env:'.length);
      apiKey = trimmedString(env[varName]) ?? '';
    } else {
      apiKey = ''; // Resolved at call time or in secrets.ts
    }
  } else if (trimmedString(profileData.apiKey)) {
    apiKey = trimmedString(profileData.apiKey)!;
    apiKeySource = 'inline';
    isPlaintextKey = true;
  } else if (trimmedString(llm?.apiKey)) {
    apiKey = trimmedString(llm?.apiKey)!;
    apiKeySource = 'inline';
    isPlaintextKey = true;
  }

  const loopback = isLoopback(validatedBaseUrl);
  if (!apiKey && !apiKeyRef && !loopback) {
    throw new ConfigError(
      'CONFIG_KEY_MISSING',
      `API key is required for non-loopback provider "${validatedBaseUrl}". Set PHOLLY_LLM_API_KEY or configure apiKey / apiKeyRef.`
    );
  }

  return {
    baseUrl: validatedBaseUrl,
    apiKey,
    model: validatedModel,
    maxIterations,
    activeProfile: selectedProfile,
    source: {
      baseUrl: baseUrlSource,
      model: modelSource,
      apiKey: apiKeySource,
      apiKeyRef,
      maxIterations: maxIterationsSource,
      envOverrides,
      isPlaintextKey
    }
  };
}
