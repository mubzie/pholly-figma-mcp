import * as readline from 'node:readline';
import { configFilePath } from '../paths.js';
import { readConfigFile, setActiveProfile, updateProfile, unsetProfile } from '../config/store.js';
import { resolveLlmConfig } from '../config/resolve.js';
import { validateBaseUrl, validateModel, parseIterations, isLoopback, validateProfileName } from '../config/schema.js';
import { ConfigError, exitCodeFor } from '../config/errors.js';
import { fingerprintSecret, maskSecret, bold, cyan, gray, green, yellow, red } from './output.js';
import { getOrCreateToken, proveLeader } from '../token.js';
import { storeProfileKey, removeProfileKey, resolveEffectiveApiKey } from '../config/secrets.js';
import { PROVIDER_PRESETS, getPreset } from '../config/presets.js';
import type { CliOptions } from '../cli.js';

interface ParsedCommandArgs {
  subcommand?: string;
  positional: string[];
  flags: Record<string, string | boolean>;
}

export function parseSubcommandArgs(args: string[]): ParsedCommandArgs {
  const [subcommand, ...rest] = args;
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < rest.length; i++) {
    const item = rest[i];
    if (item.startsWith('--')) {
      const eqIdx = item.indexOf('=');
      if (eqIdx !== -1) {
        const key = item.slice(2, eqIdx);
        const val = item.slice(eqIdx + 1);
        flags[key] = val;
      } else {
        const key = item.slice(2);
        const next = rest[i + 1];
        if (next && !next.startsWith('--')) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positional.push(item);
    }
  }

  return { subcommand, positional, flags };
}

/**
 * Resolves the profile name to use during "config init".
 * If an explicit --profile flag was provided, it takes precedence.
 * Otherwise, defaults to the preset ID (if chosen), or 'default'.
 */
export function resolveInitProfileName(explicitProfile?: string, presetId?: string): string {
  if (explicitProfile && explicitProfile.trim()) {
    return explicitProfile.trim();
  }
  if (presetId && presetId.trim()) {
    return presetId.trim();
  }
  return 'default';
}

export async function runConfigSubcommand(args: string[], options: CliOptions): Promise<number> {
  const { subcommand, positional, flags } = parseSubcommandArgs(args);
  const targetConfigPath = options.configPath ?? configFilePath();

  if (!subcommand) {
    console.error('Usage: pholly-figma-mcp config <subcommand> [options]');
    console.error('Subcommands: path, show, set, use, unset, test, models, init');
    return exitCodeFor('USAGE_ERROR');
  }

  if (subcommand === 'path') {
    console.log(targetConfigPath);
    return 0;
  }

  if (subcommand === 'show') {
    const isJson = Boolean(flags.json);
    const profile = (flags.profile as string | undefined) ?? positional[0];
    const isRemote = Boolean(flags.remote);

    if (isRemote) {
      const port = Number(process.env.PHOLLY_PORT ?? 1995);
      const token = getOrCreateToken();

      const proved = await proveLeader(port, token);
      if (!proved) {
        console.error(`pholly-figma-mcp config: cannot connect to trusted bridge on port ${port} (leader proof failed)`);
        return 1;
      }

      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 3000);
        timeout.unref();

        const response = await fetch(`http://127.0.0.1:${port}/config`, {
          headers: {
            Authorization: `Bearer ${token}`,
            Host: '127.0.0.1'
          },
          signal: controller.signal
        });
        clearTimeout(timeout);
        if (!response.ok) {
          if (response.status === 401) {
            console.error('pholly-figma-mcp config: leader authentication failed (token mismatch)');
            return 1;
          }
          console.error(`pholly-figma-mcp config: leader returned HTTP ${response.status}`);
          return 1;
        }
        const leaderData = await response.json() as any;
        if (isJson) {
          console.log(JSON.stringify(leaderData, null, 2));
          return 0;
        }

        console.log(bold(`Running Leader Configuration (version ${leaderData.version ?? 'unknown'}, port ${port}):`));
        console.log(`  ${gray('Active profile:')}  ${cyan(leaderData.source?.profile ?? 'none')}`);
        console.log(`  ${gray('Config file:')}     ${leaderData.source?.file ?? 'unknown'}`);
        if (leaderData.llm) {
          console.log(`  ${gray('Base URL:')}        ${leaderData.llm.baseUrl}`);
          console.log(`  ${gray('Model:')}           ${leaderData.llm.model}`);
          console.log(`  ${gray('Max iterations:')}  ${leaderData.llm.maxIterations}`);
          const keyInfo = leaderData.llm.apiKey;
          const keyDisplay = keyInfo?.configured ? `${keyInfo.fingerprint ?? '…'} (${keyInfo.source})` : 'none';
          console.log(`  ${gray('API key:')}         ${keyDisplay}`);
        } else {
          console.log(`  ${yellow('In-plugin assistant is not configured on the leader')}`);
        }
        if (leaderData.source?.envOverrides?.length) {
          console.log(`  ${gray('Env overrides:')}   ${yellow(leaderData.source.envOverrides.join(', '))}`);
        }
        return 0;
      } catch (err) {
        console.error(`pholly-figma-mcp config: unable to connect to running bridge leader on port ${port} (${err instanceof Error ? err.message : String(err)})`);
        return 1;
      }
    }

    let config;
    try {
      config = readConfigFile(targetConfigPath);
    } catch (err) {
      if (err instanceof ConfigError) {
        console.error(`Config error: ${err.message}`);
        return err.exitCode;
      }
      throw err;
    }

    try {
      const resolved = resolveLlmConfig(process.env, config, { profile });
      const fp = fingerprintSecret(resolved.apiKey);
      const isConfigured = Boolean(resolved.apiKey || resolved.source.apiKeyRef);

      if (isJson) {
        const output = {
          version: config?.version ?? 1,
          source: {
            file: targetConfigPath,
            profile: resolved.activeProfile,
            envOverrides: resolved.source.envOverrides
          },
          llm: {
            baseUrl: resolved.baseUrl,
            model: resolved.model,
            maxIterations: resolved.maxIterations,
            apiKey: {
              configured: isConfigured,
              source: resolved.source.apiKeyRef ? `ref (${resolved.source.apiKeyRef})` : resolved.source.apiKey,
              fingerprint: isConfigured ? (resolved.source.apiKeyRef ? `ref:${resolved.source.apiKeyRef}` : fp.fingerprint) : null,
              sha256: resolved.apiKey ? fp.sha256Prefix : null,
              plaintext: resolved.source.isPlaintextKey
            }
          }
        };
        console.log(JSON.stringify(output, null, 2));
        return 0;
      }

      console.log(bold('Effective Assistant Configuration:'));
      console.log(`  ${gray('Active profile:')}  ${cyan(resolved.activeProfile)}`);
      console.log(`  ${gray('Config file:')}     ${targetConfigPath}`);
      console.log(`  ${gray('Base URL:')}        ${resolved.baseUrl} ${gray(`(source: ${resolved.source.baseUrl})`)}`);
      console.log(`  ${gray('Model:')}           ${resolved.model} ${gray(`(source: ${resolved.source.model})`)}`);
      console.log(`  ${gray('Max iterations:')}  ${resolved.maxIterations} ${gray(`(source: ${resolved.source.maxIterations})`)}`);

      let keyDisplay = 'none';
      if (resolved.source.apiKeyRef) {
        keyDisplay = `${resolved.source.apiKeyRef} ${gray('(secret ref)')}`;
      } else if (resolved.apiKey) {
        keyDisplay = `${maskSecret(resolved.apiKey)} ${yellow('(plaintext)')}`;
      }
      console.log(`  ${gray('API key:')}         ${keyDisplay} ${gray(`(source: ${resolved.source.apiKey})`)}`);

      if (resolved.source.envOverrides.length > 0) {
        console.log(`  ${gray('Env overrides:')}   ${yellow(resolved.source.envOverrides.join(', '))}`);
      }

      return 0;
    } catch (err) {
      if (err instanceof ConfigError) {
        console.error(`Config error: ${err.message}`);
        return err.exitCode;
      }
      throw err;
    }
  }

  if (subcommand === 'use') {
    const profile = (flags.profile as string | undefined) ?? positional[0];
    if (!profile) {
      console.error('Usage: pholly-figma-mcp config use <profile>');
      return exitCodeFor('USAGE_ERROR');
    }

    try {
      const { previous, current } = setActiveProfile(targetConfigPath, profile);
      if (previous && previous !== current) {
        console.log(`Switched active profile: ${previous} -> ${green(current)}`);
      } else {
        console.log(`Active profile set to ${green(current)}`);
      }
      return 0;
    } catch (err) {
      if (err instanceof ConfigError) {
        console.error(`Config error: ${err.message}`);
        return err.exitCode;
      }
      throw err;
    }
  }

  if (subcommand === 'set') {
    const profile = (flags.profile as string | undefined) ?? positional[0];
    if (!profile) {
      console.error('Usage: pholly-figma-mcp config set --profile <name> [--base-url <url>] [--model <model>] [--max-iterations <num>]');
      return exitCodeFor('USAGE_ERROR');
    }

    const updates: Record<string, unknown> = {};

    if (flags['base-url'] !== undefined) {
      updates.baseUrl = validateBaseUrl(String(flags['base-url']), '--base-url');
    }

    if (flags.model !== undefined) {
      updates.model = validateModel(String(flags.model), '--model');
    }

    if (flags['max-iterations'] !== undefined) {
      updates.maxIterations = parseIterations(flags['max-iterations']);
    }

    if (Object.keys(updates).length === 0) {
      console.error('No configuration fields provided to set.');
      console.error('Specify at least one of: --base-url <url>, --model <model>, --max-iterations <num>');
      return exitCodeFor('USAGE_ERROR');
    }

    try {
      const { updated } = updateProfile(targetConfigPath, profile, updates);
      console.log(`Updated profile ${green(profile)}:`);
      for (const [k, v] of Object.entries(updates)) {
        console.log(`  ${gray(k)}: ${String(v)}`);
      }
      return 0;
    } catch (err) {
      if (err instanceof ConfigError) {
        console.error(`Config error: ${err.message}`);
        return err.exitCode;
      }
      throw err;
    }
  }

  if (subcommand === 'unset') {
    const profile = (flags.profile as string | undefined) ?? positional[0];
    if (!profile) {
      console.error('Usage: pholly-figma-mcp config unset --profile <name> [--base-url] [--model] [--max-iterations]');
      return exitCodeFor('USAGE_ERROR');
    }

    const fieldsToUnset: string[] = [];
    if (flags['base-url']) fieldsToUnset.push('baseUrl');
    if (flags.model) fieldsToUnset.push('model');
    if (flags['max-iterations']) fieldsToUnset.push('maxIterations');

    try {
      unsetProfile(targetConfigPath, profile, fieldsToUnset.length > 0 ? fieldsToUnset : undefined);
      if (fieldsToUnset.length > 0) {
        console.log(`Removed fields [${fieldsToUnset.join(', ')}] from profile ${green(profile)}`);
      } else {
        // Verify the profile is actually gone from the file
        const verify = readConfigFile(targetConfigPath);
        if (verify?.llm?.profiles && profile in verify.llm.profiles) {
          console.error(`Error: profile "${profile}" still present in config after removal.`);
          return 1;
        }
        console.log(`Removed profile ${green(profile)}`);
      }
      return 0;
    } catch (err) {
      if (err instanceof ConfigError) {
        console.error(`Config error: ${err.message}`);
        return err.exitCode;
      }
      throw err;
    }
  }

  if (subcommand === 'test') {
    const profile = (flags.profile as string | undefined) ?? positional[0];
    const withCompletion = Boolean(flags.completion);

    let resolved;
    try {
      const config = readConfigFile(targetConfigPath);
      resolved = resolveLlmConfig(process.env, config, { profile });
    } catch (err) {
      if (err instanceof ConfigError) {
        console.error(`Config error: ${err.message}`);
        return err.exitCode;
      }
      throw err;
    }

    console.log(bold(`Testing provider configuration for profile "${resolved.activeProfile}":`));
    console.log(`  ${gray('Base URL:')}  ${resolved.baseUrl}`);
    console.log(`  ${gray('Model:')}     ${resolved.model}`);
    const keyInfo = resolved.apiKey ? maskSecret(resolved.apiKey) : (resolved.source.apiKeyRef ?? 'none');
    console.log(`  ${gray('API Key:')}   ${keyInfo}`);

    if (resolved.baseUrl.startsWith('http://') && !isLoopback(resolved.baseUrl)) {
      console.log(`  ${yellow(`⚠ Warning: non-loopback provider uses http:// (${resolved.baseUrl}); consider https:// for security`)}`);
    }

    // Resolve secret ref if apiKey is stored as ref
    if (!resolved.apiKey && resolved.source.apiKeyRef) {
      try {
        resolved.apiKey = await resolveEffectiveApiKey(resolved);
      } catch (err: any) {
        console.error(`  ${red(`✖ Failed to resolve secret ref ${resolved.source.apiKeyRef}: ${err.message}`)}`);
        return 3;
      }
    }

    const headers: Record<string, string> = {
      'content-type': 'application/json'
    };
    if (resolved.apiKey) {
      headers.Authorization = `Bearer ${resolved.apiKey}`;
    }

    // 1. Probe /models
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);
      timeout.unref();

      const res = await fetch(`${resolved.baseUrl}/models`, {
        headers,
        signal: controller.signal
      });
      clearTimeout(timeout);

      if (res.status === 401 || res.status === 403) {
        console.error(`  ${red(`✖ Provider authentication failed: HTTP ${res.status} (verify your API key)`)}`);
        return 3;
      }

      if (!res.ok) {
        console.error(`  ${red(`✖ Provider probe failed: HTTP ${res.status}`)}`);
        return 3;
      }

      console.log(`  ${green('✔ GET /models connected successfully (HTTP 200)')}`);
    } catch (err: any) {
      console.error(`  ${red(`✖ Provider unreachable at ${resolved.baseUrl}: ${err.message}`)}`);
      return 3;
    }

    // 2. Optional completion probe
    if (withCompletion) {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 10000);
        timeout.unref();

        const res = await fetch(`${resolved.baseUrl}/chat/completions`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model: resolved.model,
            messages: [{ role: 'user', content: 'test' }],
            max_tokens: 1
          }),
          signal: controller.signal
        });
        clearTimeout(timeout);

        if (!res.ok) {
          console.error(`  ${red(`✖ Completion probe failed: HTTP ${res.status}`)}`);
          return 3;
        }

        console.log(`  ${green(`✔ Completion probe succeeded for model "${resolved.model}"`)}`);
      } catch (err: any) {
        console.error(`  ${red(`✖ Completion probe failed: ${err.message}`)}`);
        return 3;
      }
    }

    console.log(green('\nProvider test passed successfully!'));
    return 0;
  }

  if (subcommand === 'set-key') {
    const profile = (flags.profile as string | undefined) ?? positional[0];
    const extraPositional = flags.profile ? positional : positional.slice(1);

    if (flags['api-key'] || flags.key || extraPositional.length > 0) {
      console.error(red('Security error: API keys must never be passed as CLI flags or arguments.'));
      console.error('Run "pholly-figma-mcp config set-key" with hidden prompt or use "--stdin".');
      return exitCodeFor('USAGE_ERROR');
    }

    if (!profile) {
      console.error('Usage: pholly-figma-mcp config set-key --profile <name> [--stdin]');
      return exitCodeFor('USAGE_ERROR');
    }

    try {
      validateProfileName(profile);
    } catch (err) {
      if (err instanceof ConfigError) {
        console.error(`Config error: ${err.message}`);
        return err.exitCode;
      }
      throw err;
    }

    const useStdin = Boolean(flags.stdin);
    let secretKey = '';
    try {
      if (useStdin) {
        const chunks: Buffer[] = [];
        for await (const chunk of process.stdin) {
          chunks.push(Buffer.from(chunk));
        }
        secretKey = Buffer.concat(chunks).toString('utf8').replace(/[\r\n]+$/, '').trim();
        if (!secretKey) {
          console.error('Error: Empty key provided via stdin.');
          return exitCodeFor('USAGE_ERROR');
        }
      } else if (!process.stdin.isTTY) {
        console.error('Error: stdin is not a TTY. Use "--stdin" to pass a key non-interactively.');
        return exitCodeFor('USAGE_ERROR');
      } else {
        secretKey = await new Promise<string>((resolvePrompt, rejectPrompt) => {
          process.stdout.write(`Enter API key for profile "${profile}" (hidden): `);
          const rl = readline.createInterface({
            input: process.stdin,
            output: process.stdout,
            terminal: true
          });
          (rl as any)._writeToOutput = (str: string) => {
            if (str === '\r\n' || str === '\n') {
              process.stdout.write('\n');
            } else {
              process.stdout.write('*');
            }
          };
          rl.question('', answer => {
            rl.close();
            const trimmed = answer.trim();
            if (!trimmed) rejectPrompt(new ConfigError('USAGE_ERROR', 'API key cannot be empty'));
            else resolvePrompt(trimmed);
          });
        });
      }
    } catch (err: any) {
      console.error(`Error: ${err.message}`);
      return exitCodeFor('USAGE_ERROR');
    }

    try {
      const result = await storeProfileKey(profile, secretKey);
      // Update profile in config.json to reference this key and remove any inline plaintext
      const existing = readConfigFile(targetConfigPath);
      const profileData = existing?.llm?.profiles?.[profile] ?? {};
      delete profileData.apiKey;
      profileData.apiKeyRef = result.ref;

      updateProfile(targetConfigPath, profile, profileData, true);

      console.log(`✔ Key securely stored for profile ${green(profile)} (${cyan(result.ref)})`);
      if (!result.isKeychain) {
        console.log(`  ${yellow(`⚠ Keychain unavailable. Key saved in restricted mode 0600 file: ${result.fallbackPath}`)}`);
      }
      if (!profileData.baseUrl || !profileData.model) {
        console.log(`  ${yellow(`⚠ Profile "${profile}" does not yet have baseUrl/model configured. Set them with: pholly-figma-mcp config set --profile ${profile} --base-url <url> --model <model>`)}`);
      }
      return 0;
    } catch (err: any) {
      console.error(`Config error: ${err.message}`);
      return exitCodeFor('CONFIG_FILE_ERROR');
    }
  }

  if (subcommand === 'unset-key') {
    const profile = (flags.profile as string | undefined) ?? positional[0];
    if (!profile) {
      console.error('Usage: pholly-figma-mcp config unset-key --profile <name>');
      return exitCodeFor('USAGE_ERROR');
    }

    try {
      validateProfileName(profile);
      const existing = readConfigFile(targetConfigPath);
      const profileData = existing?.llm?.profiles?.[profile];
      const existingRef = profileData?.apiKeyRef;

      await removeProfileKey(profile, existingRef);

      if (profileData) {
        delete profileData.apiKeyRef;
        delete profileData.apiKey;
        updateProfile(targetConfigPath, profile, profileData, true);
      }

      console.log(`✔ Removed key for profile ${green(profile)}`);
      return 0;
    } catch (err: any) {
      if (err instanceof ConfigError) {
        console.error(`Config error: ${err.message}`);
        return err.exitCode;
      }
      console.error(`Config error: ${err.message}`);
      return exitCodeFor('CONFIG_FILE_ERROR');
    }
  }

  if (subcommand === 'migrate-key') {
    const profile = (flags.profile as string | undefined) ?? positional[0];
    if (!profile) {
      console.error('Usage: pholly-figma-mcp config migrate-key --profile <name>');
      return exitCodeFor('USAGE_ERROR');
    }

    try {
      validateProfileName(profile);
      const existing = readConfigFile(targetConfigPath);
      const profileData = existing?.llm?.profiles?.[profile];
      const plaintextKey = profileData?.apiKey;

      if (!plaintextKey || typeof plaintextKey !== 'string') {
        console.log(`Profile "${profile}" has no plaintext key to migrate.`);
        return 0;
      }

      const result = await storeProfileKey(profile, plaintextKey);
      delete profileData.apiKey;
      profileData.apiKeyRef = result.ref;

      updateProfile(targetConfigPath, profile, profileData, true);
      console.log(`✔ Migrated plaintext key for profile ${green(profile)} to ${cyan(result.ref)}`);
      return 0;
    } catch (err: any) {
      if (err instanceof ConfigError) {
        console.error(`Config error: ${err.message}`);
        return err.exitCode;
      }
      console.error(`Config error: ${err.message}`);
      return exitCodeFor('CONFIG_FILE_ERROR');
    }
  }

  if (subcommand === 'models') {
    const profile = (flags.profile as string | undefined) ?? positional[0];
    const setModel = flags.set as string | undefined;

    let resolved;
    try {
      const config = readConfigFile(targetConfigPath);
      resolved = resolveLlmConfig(process.env, config, { profile });
    } catch (err) {
      if (err instanceof ConfigError) {
        console.error(`Config error: ${err.message}`);
        return err.exitCode;
      }
      throw err;
    }

    let apiKey = resolved.apiKey;
    if (!apiKey && resolved.source.apiKeyRef) {
      try {
        apiKey = await resolveEffectiveApiKey(resolved);
      } catch (err: any) {
        console.error(`Failed to resolve API key: ${err.message}`);
        return 3;
      }
    }

    const headers: Record<string, string> = {};
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      timeout.unref();

      const res = await fetch(`${resolved.baseUrl}/models`, {
        headers,
        signal: controller.signal
      });
      clearTimeout(timeout);

      if (!res.ok) {
        console.error(`Error querying models from ${resolved.baseUrl}: HTTP ${res.status}`);
        return 3;
      }

      const data = await res.json() as any;
      let rawList: any[] = [];
      if (Array.isArray(data)) rawList = data;
      else if (Array.isArray(data.data)) rawList = data.data;

      const modelIds: string[] = rawList
        .map(m => typeof m === 'string' ? m : m.id)
        .filter(Boolean);

      if (setModel) {
        let validatedModel: string;
        try {
          validatedModel = validateModel(setModel, '--set');
        } catch (err) {
          if (err instanceof ConfigError) {
            console.error(`Config error: ${err.message}`);
            return err.exitCode;
          }
          throw err;
        }
        updateProfile(targetConfigPath, resolved.activeProfile, { model: validatedModel });
        console.log(`✔ Updated model for profile "${resolved.activeProfile}" to: ${green(validatedModel)}`);
        return 0;
      }

      console.log(bold(`Available models for profile "${resolved.activeProfile}" (${resolved.baseUrl}):`));
      if (modelIds.length === 0) {
        console.log('  No models returned by provider');
      } else {
        for (const id of modelIds) {
          const isCurrent = id === resolved.model;
          console.log(`  ${isCurrent ? green(`* ${id} (current)`) : `  ${id}`}`);
        }
      }
      return 0;
    } catch (err: any) {
      console.error(`Error querying models: ${err.message}`);
      return 3;
    }
  }

  if (subcommand === 'init') {
    const isNonInteractive = Boolean(flags['non-interactive']);
    const presetId = flags.preset as string | undefined;
    const explicitProfile = flags.profile as string | undefined;
    const profileName = resolveInitProfileName(explicitProfile, presetId);
    const baseUrlOverride = flags['base-url'] as string | undefined;
    const modelOverride = flags.model as string | undefined;

    if (flags.key !== undefined || flags['api-key'] !== undefined) {
      console.error(red('Security error: API keys must never be passed as CLI flags or arguments.'));
      console.error('Use "--key-stdin", "--key-ref <ref>" (e.g. env:NAME or keychain:NAME), or run interactively.');
      return exitCodeFor('USAGE_ERROR');
    }

    try {
      if (explicitProfile) {
        validateProfileName(explicitProfile);
      } else if (isNonInteractive) {
        validateProfileName(profileName);
      }
    } catch (err) {
      if (err instanceof ConfigError) {
        console.error(`Config error: ${err.message}`);
        return err.exitCode;
      }
      throw err;
    }

    let apiKeyRefToSet: string | undefined;
    if (flags['key-ref']) {
      const refVal = String(flags['key-ref']).trim();
      if (!refVal.startsWith('env:') && !refVal.startsWith('file:') && !refVal.startsWith('keychain:')) {
        console.error('Error: --key-ref must start with "env:", "file:", or "keychain:".');
        return exitCodeFor('USAGE_ERROR');
      }
      apiKeyRefToSet = refVal;
    }

    let stdinKey: string | undefined;
    if (flags['key-stdin']) {
      const chunks: Buffer[] = [];
      for await (const chunk of process.stdin) {
        chunks.push(Buffer.from(chunk));
      }
      stdinKey = Buffer.concat(chunks).toString('utf8').replace(/[\r\n]+$/, '').trim();
      if (!stdinKey) {
        console.error('Error: Empty key provided via --key-stdin.');
        return exitCodeFor('USAGE_ERROR');
      }
    }

    if (isNonInteractive) {
      const preset = presetId ? getPreset(presetId) : undefined;
      const baseUrl = baseUrlOverride ?? preset?.baseUrl;
      const model = modelOverride ?? preset?.defaultModel;

      if (!baseUrl) {
        console.error('Error: In non-interactive mode, --preset or --base-url is required.');
        return exitCodeFor('USAGE_ERROR');
      }

      if (!model) {
        console.error('Error: In non-interactive mode, --model is required when custom --base-url is used without a preset.');
        return exitCodeFor('USAGE_ERROR');
      }

      let validUrl: string;
      let validModel: string;
      try {
        validUrl = validateBaseUrl(baseUrl);
        validModel = validateModel(model);
      } catch (err) {
        if (err instanceof ConfigError) {
          console.error(`Config error: ${err.message}`);
          return err.exitCode;
        }
        throw err;
      }

      if (stdinKey) {
        const stored = await storeProfileKey(profileName, stdinKey);
        apiKeyRefToSet = stored.ref;
      }

      updateProfile(targetConfigPath, profileName, {
        baseUrl: validUrl,
        model: validModel,
        ...(apiKeyRefToSet ? { apiKeyRef: apiKeyRefToSet } : {})
      });
      setActiveProfile(targetConfigPath, profileName);

      console.log(`✔ Config initialized for profile "${profileName}"`);
      return 0;
    }

    // Interactive Wizard
    console.log(bold('Pholly Figma MCP Configuration Setup\n'));
    console.log('Select a provider preset:');
    PROVIDER_PRESETS.forEach((p, idx) => {
      console.log(`  ${idx + 1}) ${bold(p.name)} (${gray(p.baseUrl)})`);
    });
    console.log(`  ${PROVIDER_PRESETS.length + 1}) Custom OpenAI-compatible endpoint`);

    const ask = (promptText: string): Promise<string> => {
      return new Promise(res => {
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
        rl.question(promptText, ans => {
          rl.close();
          res(ans.trim());
        });
      });
    };

    const choiceStr = await ask(`\nChoice [1-${PROVIDER_PRESETS.length + 1}]: `);
    const choiceNum = parseInt(choiceStr, 10);
    const selectedPreset = (choiceNum >= 1 && choiceNum <= PROVIDER_PRESETS.length)
      ? PROVIDER_PRESETS[choiceNum - 1]
      : undefined;

    const defaultUrl = selectedPreset ? selectedPreset.baseUrl : 'https://api.openai.com/v1';
    const enteredUrl = (await ask(`Base URL [${defaultUrl}]: `)) || defaultUrl;
    const validUrl = validateBaseUrl(enteredUrl);

    const defaultModel = selectedPreset?.defaultModel ?? 'gpt-4.1-mini';
    const enteredModel = (await ask(`Model name [${defaultModel}]: `)) || defaultModel;
    const validModel = validateModel(enteredModel);

    const chosenProfile = resolveInitProfileName(explicitProfile, selectedPreset?.id);
    validateProfileName(chosenProfile);

    updateProfile(targetConfigPath, chosenProfile, {
      baseUrl: validUrl,
      model: validModel
    });
    setActiveProfile(targetConfigPath, chosenProfile);

    if (stdinKey) {
      const stored = await storeProfileKey(chosenProfile, stdinKey);
      updateProfile(targetConfigPath, chosenProfile, { apiKeyRef: stored.ref });
    } else if (apiKeyRefToSet) {
      updateProfile(targetConfigPath, chosenProfile, { apiKeyRef: apiKeyRefToSet });
    } else {
      const needsKey = !isLoopback(validUrl);
      if (needsKey) {
        const enteredKey = await new Promise<string>((resolvePrompt) => {
          process.stdout.write(`Enter API key for ${chosenProfile} (hidden): `);
          const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
          (rl as any)._writeToOutput = (s: string) => {
            if (s === '\n' || s === '\r\n') process.stdout.write('\n');
            else process.stdout.write('*');
          };
          rl.question('', ans => {
            rl.close();
            resolvePrompt(ans.trim());
          });
        });
        if (enteredKey) {
          const stored = await storeProfileKey(chosenProfile, enteredKey);
          updateProfile(targetConfigPath, chosenProfile, { apiKeyRef: stored.ref });
        }
      }
    }

    console.log(green(`\n✔ Successfully configured profile "${chosenProfile}"!`));
    console.log(bold('\nTesting connection...'));
    return runConfigSubcommand(['test', '--profile', chosenProfile], options);
  }

  console.error(`pholly-figma-mcp config: subcommand "${subcommand}" not yet implemented`);
  return exitCodeFor('USAGE_ERROR');
}
