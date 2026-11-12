import { existsSync, statSync } from 'node:fs';
import { configFilePath, tokenFilePath } from '../paths.js';
import { readConfigFile } from '../config/store.js';
import { resolveLlmConfig } from '../config/resolve.js';
import { isLoopback } from '../config/schema.js';
import { getOrCreateToken, proveLeader } from '../token.js';
import { resolveEffectiveApiKey } from '../config/secrets.js';
import { maskSecret, bold, green, red, yellow, gray, cyan } from './output.js';
import type { CliOptions } from '../cli.js';

export interface DoctorCheckResult {
  id: string;
  name: string;
  status: 'pass' | 'fail' | 'warn' | 'skip';
  message: string;
  code?: string;
  details?: Record<string, unknown>;
}

export interface DoctorReport {
  ok: boolean;
  timestamp: string;
  checks: DoctorCheckResult[];
}

export async function runDoctorDiagnostics(options: CliOptions): Promise<DoctorReport> {
  const checks: DoctorCheckResult[] = [];
  const targetConfig = options.configPath ?? configFilePath();
  const tokenPath = tokenFilePath();
  const port = Number(process.env.PHOLLY_PORT ?? 1995);

  // 1. Config file check
  if (!existsSync(targetConfig)) {
    checks.push({
      id: 'config_exists',
      name: 'Config file exists',
      status: 'warn',
      code: 'CONFIG_NOT_FOUND',
      message: `Config file not found at ${targetConfig} (will be created on first "config set")`
    });
  } else {
    checks.push({
      id: 'config_exists',
      name: 'Config file exists',
      status: 'pass',
      message: `Config file exists at ${targetConfig}`
    });
    try {
      if (process.platform !== 'win32') {
        const mode = statSync(targetConfig).mode & 0o777;
        if ((mode & 0o077) !== 0) {
          checks.push({
            id: 'config_permissions',
            name: 'Config file permissions',
            status: 'warn',
            code: 'TOKEN_MODE',
            message: `Config file permissions are 0${mode.toString(8)}, expected 0600 (owner-only)`
          });
        } else {
          checks.push({
            id: 'config_permissions',
            name: 'Config file permissions',
            status: 'pass',
            message: 'Config file is owner-only (0600)'
          });
        }
      }
    } catch {
      /* ignore stat error */
    }

    try {
      readConfigFile(targetConfig);
      checks.push({
        id: 'config_json',
        name: 'Config JSON valid',
        status: 'pass',
        message: 'Config file parsed successfully'
      });
    } catch (err) {
      checks.push({
        id: 'config_json',
        name: 'Config JSON valid',
        status: 'fail',
        code: 'CONFIG_INVALID_JSON',
        message: err instanceof Error ? err.message : String(err)
      });
    }
  }

  // 2. Token file check
  if (existsSync(tokenPath)) {
    if (process.platform !== 'win32') {
      const mode = statSync(tokenPath).mode & 0o777;
      if ((mode & 0o077) !== 0) {
        checks.push({
          id: 'token_permissions',
          name: 'Token file permissions',
          status: 'warn',
          code: 'TOKEN_MODE',
          message: `Token file permissions are 0${mode.toString(8)}, expected 0600 (owner-only)`
        });
      } else {
        checks.push({
          id: 'token_permissions',
          name: 'Token file permissions',
          status: 'pass',
          message: 'Token file is owner-only (0600)'
        });
      }
    }
  }

  // 3. Configuration resolution check
  let resolvedConfig: ReturnType<typeof resolveLlmConfig> | null = null;
  try {
    const configData = existsSync(targetConfig) ? readConfigFile(targetConfig) : null;
    resolvedConfig = resolveLlmConfig(process.env, configData, { configFilePath: targetConfig });

    checks.push({
      id: 'config_resolution',
      name: 'Configuration resolution',
      status: 'pass',
      message: `Profile "${resolvedConfig.activeProfile}" resolved successfully (model: ${resolvedConfig.model})`
    });

    // Remote HTTP warning
    if (resolvedConfig.baseUrl.startsWith('http://') && !isLoopback(resolvedConfig.baseUrl)) {
      checks.push({
        id: 'insecure_http',
        name: 'Provider transport security',
        status: 'warn',
        code: 'CONFIG_INSECURE_HTTP',
        message: `Non-loopback provider uses insecure http:// (${resolvedConfig.baseUrl}); consider https://`
      });
    } else {
      checks.push({
        id: 'insecure_http',
        name: 'Provider transport security',
        status: 'pass',
        message: isLoopback(resolvedConfig.baseUrl) ? 'Loopback provider (http permitted)' : 'TLS enabled (https://)'
      });
    }
  } catch (err: any) {
    checks.push({
      id: 'config_resolution',
      name: 'Configuration resolution',
      status: 'fail',
      code: err.code ?? 'CONFIG_RESOLUTION_ERROR',
      message: err.message
    });
  }

  // 4. Provider reachability and auth check
  if (resolvedConfig) {
    let apiKey = resolvedConfig.apiKey;
    let secretResolutionFailed = false;

    if (!apiKey && resolvedConfig.source.apiKeyRef) {
      try {
        apiKey = await resolveEffectiveApiKey(resolvedConfig);
        checks.push({
          id: 'secret_resolution',
          name: 'API key secret resolution',
          status: 'pass',
          message: `Secret ref "${resolvedConfig.source.apiKeyRef}" resolved successfully`
        });
      } catch (err: any) {
        secretResolutionFailed = true;
        checks.push({
          id: 'secret_resolution',
          name: 'API key secret resolution',
          status: 'fail',
          code: err.code ?? 'CONFIG_KEY_MISSING',
          message: `Failed to resolve secret ref "${resolvedConfig.source.apiKeyRef}": ${err.message}`
        });
      }
    }

    if (secretResolutionFailed) {
      checks.push({
        id: 'provider_reachability',
        name: 'Provider reachability & auth',
        status: 'skip',
        code: 'KEY_UNRESOLVED',
        message: 'Skipping provider reachability probe because secret ref could not be resolved'
      });
    } else {
      try {
        const headers: Record<string, string> = {};
        if (apiKey) {
          headers.Authorization = `Bearer ${apiKey}`;
        }
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 5000);
        timeout.unref();

        const modelsUrl = `${resolvedConfig.baseUrl}/models`;
        const res = await fetch(modelsUrl, {
          headers,
          signal: controller.signal
        });
        clearTimeout(timeout);

        if (res.ok) {
          checks.push({
            id: 'provider_reachability',
            name: 'Provider reachability & auth',
            status: 'pass',
            message: `Connected to ${resolvedConfig.baseUrl} (HTTP ${res.status})`
          });
        } else if (res.status === 401 || res.status === 403) {
          checks.push({
            id: 'provider_reachability',
            name: 'Provider reachability & auth',
            status: 'fail',
            code: 'PROVIDER_AUTH',
            message: `Provider authentication failed (HTTP ${res.status}). Verify API key for ${resolvedConfig.activeProfile}.`
          });
        } else {
          checks.push({
            id: 'provider_reachability',
            name: 'Provider reachability & auth',
            status: 'warn',
            code: 'PROVIDER_ERROR',
            message: `Provider returned HTTP ${res.status} on /models probe`
          });
        }
      } catch (err: any) {
        checks.push({
          id: 'provider_reachability',
          name: 'Provider reachability & auth',
          status: 'fail',
          code: 'PROVIDER_UNREACHABLE',
          message: `Could not connect to provider at ${resolvedConfig.baseUrl}: ${err.message}`
        });
      }
    }
  }

  // 5. Leader bridge inspection & mismatch check
  try {
    const token = getOrCreateToken();
    const proved = await proveLeader(port, token, 2000);
    if (!proved) {
      checks.push({
        id: 'bridge_status',
        name: 'Bridge leader status',
        status: 'skip',
        message: `No trusted bridge is currently running on port ${port}`
      });
    } else {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 2000);
      timeout.unref();

      const leaderRes = await fetch(`http://127.0.0.1:${port}/config`, {
        headers: {
          Authorization: `Bearer ${token}`,
          Host: '127.0.0.1'
        },
        signal: controller.signal
      });
      clearTimeout(timeout);

      if (leaderRes.ok) {
        const leaderData = await leaderRes.json() as any;
        const leaderModel = leaderData?.llm?.model;
        const leaderProfile = leaderData?.source?.profile;

        checks.push({
          id: 'bridge_status',
          name: 'Bridge leader status',
          status: 'pass',
          message: `Bridge is running on port ${port} (version: ${leaderData?.version})`
        });

        if (resolvedConfig && leaderModel && resolvedConfig.model !== leaderModel) {
          checks.push({
            id: 'bridge_disk_mismatch',
            name: 'Bridge vs disk config match',
            status: 'warn',
            code: 'MISMATCH',
            message: `Leader is running model "${leaderModel}" (profile: ${leaderProfile}), but disk config specifies "${resolvedConfig.model}" (profile: ${resolvedConfig.activeProfile})`
          });
        } else {
          checks.push({
            id: 'bridge_disk_mismatch',
            name: 'Bridge vs disk config match',
            status: 'pass',
            message: 'Running bridge config matches disk configuration'
          });
        }
      } else {
        checks.push({
          id: 'bridge_status',
          name: 'Bridge leader status',
          status: 'warn',
          code: 'BRIDGE_AUTH',
          message: `Bridge answered on port ${port} but returned HTTP ${leaderRes.status}`
        });
      }
    }
  } catch {
    checks.push({
      id: 'bridge_status',
      name: 'Bridge leader status',
      status: 'skip',
      message: `No bridge is currently running on port ${port}`
    });
  }

  const ok = !checks.some(c => c.status === 'fail');
  return {
    ok,
    timestamp: new Date().toISOString(),
    checks
  };
}

export async function runDoctorCommand(subArgs: string[], options: CliOptions): Promise<number> {
  const isJson = subArgs.includes('--json');
  const report = await runDoctorDiagnostics(options);

  if (isJson) {
    console.log(JSON.stringify(report, null, 2));
    return report.ok ? 0 : 1;
  }

  console.log(bold('Pholly Figma MCP Diagnostics (doctor):\n'));
  for (const check of report.checks) {
    let icon = green('✔');
    if (check.status === 'fail') icon = red('✖');
    else if (check.status === 'warn') icon = yellow('⚠');
    else if (check.status === 'skip') icon = gray('○');

    console.log(`  ${icon} ${bold(check.name)}`);
    console.log(`    ${gray(check.message)}`);
    if (check.code && check.status !== 'pass') {
      console.log(`    ${cyan(`[code: ${check.code}]`)}`);
    }
  }

  console.log('');
  if (report.ok) {
    console.log(green('✔ Doctor checks passed. Assistant is ready to use.'));
    return 0;
  } else {
    console.log(red('✖ Doctor found configuration or connection issues. See above for details.'));
    return 1;
  }
}
