import { existsSync, statSync, watch as fsWatch, type FSWatcher } from 'node:fs';
import { dirname } from 'node:path';
import { configFilePath } from '../paths.js';
import { readConfigFile } from './store.js';
import { resolveLlmConfig, type ResolvedLlmConfig } from './resolve.js';
import { ConfigError } from './errors.js';

export interface ConfigState {
  current: ResolvedLlmConfig | null;
  loadedAt: number;
  configPath: string;
  error?: ConfigError | Error;
}

export interface WatcherOptions {
  configPath?: string;
  env?: NodeJS.ProcessEnv;
  debounceMs?: number;
  pollIntervalMs?: number;
  onReload?: (state: ConfigState) => void;
  logger?: {
    info: (msg: string) => void;
    error: (msg: string) => void;
  };
}

export function createConfigState(
  configPath: string = configFilePath(),
  env: NodeJS.ProcessEnv = process.env
): ConfigState {
  try {
    const file = readConfigFile(configPath);
    const resolved = resolveLlmConfig(env, file, { configFilePath: configPath });
    return {
      current: resolved,
      loadedAt: Date.now(),
      configPath
    };
  } catch (err) {
    return {
      current: null,
      loadedAt: Date.now(),
      configPath,
      error: err instanceof Error ? err : new Error(String(err))
    };
  }
}

export function startConfigWatcher(
  state: ConfigState,
  options: WatcherOptions = {}
): { stop: () => void; reload: () => boolean } {
  const configPath = options.configPath ?? state.configPath;
  const env = options.env ?? process.env;
  const debounceMs = options.debounceMs ?? 150;
  const pollIntervalMs = options.pollIntervalMs ?? 2000;
  const logger = options.logger ?? {
    info: msg => console.error(msg),
    error: msg => console.error(msg)
  };

  let debounceTimer: NodeJS.Timeout | null = null;
  let pollTimer: NodeJS.Timeout | null = null;
  let fileWatcher: FSWatcher | null = null;
  let dirWatcher: FSWatcher | null = null;
  let lastMtime = 0;
  let stopped = false;

  try {
    if (existsSync(configPath)) {
      lastMtime = statSync(configPath).mtimeMs;
    }
  } catch {
    /* best effort */
  }

  function performReload(): boolean {
    if (stopped) return false;
    try {
      const file = readConfigFile(configPath);
      const next = resolveLlmConfig(env, file, { configFilePath: configPath });

      const prev = state.current;
      const prevModel = prev?.model ?? 'none';
      const prevProfile = prev?.activeProfile ?? 'none';

      state.current = next;
      state.loadedAt = Date.now();
      delete state.error;

      if (prevModel !== next.model || prevProfile !== next.activeProfile) {
        logger.info(
          `pholly-figma-mcp: provider config reloaded: model ${prevModel} -> ${next.model}, profile ${next.activeProfile}`
        );
      } else {
        logger.info(`pholly-figma-mcp: provider config reloaded (profile ${next.activeProfile})`);
      }

      options.onReload?.(state);
      return true;
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      state.error = error;

      // Distinguish between a corrupt/unreadable file and an intentional config
      // change that makes resolution fail (e.g. key removed from a non-loopback
      // profile).  Corrupt JSON or I/O errors mean "keep previous config".
      // A resolution error on a successfully parsed file means the user's new
      // intent should be honoured — clear the current config so the old key is
      // not kept in use.
      const isParseOrIOError =
        err instanceof ConfigError &&
        (err.code === 'CONFIG_INVALID_JSON' || err.code === 'CONFIG_FILE_ERROR');

      if (isParseOrIOError) {
        logger.error(
          `pholly-figma-mcp: config reload failed: ${error.message} (keeping previous config)`
        );
      } else {
        // The file was readable and parsed, but resolution failed (e.g.
        // CONFIG_KEY_MISSING after the operator removed the key).  Honour the
        // user's intent: disable the assistant until the config is fixed.
        state.current = null;
        state.loadedAt = Date.now();
        logger.error(
          `pholly-figma-mcp: config reload failed: ${error.message} (assistant disabled until config is fixed)`
        );
        options.onReload?.(state);
      }

      return false;
    }
  }

  function scheduleReload() {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
    }
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      performReload();
    }, debounceMs);
    debounceTimer.unref();
  }

  function setupWatchers() {
    try {
      if (existsSync(configPath)) {
        fileWatcher = fsWatch(configPath, () => scheduleReload());
        fileWatcher.on('error', () => {});
      }
    } catch {
      /* fallback to dir watch and polling */
    }

    const dir = dirname(configPath);
    try {
      if (existsSync(dir)) {
        dirWatcher = fsWatch(dir, (_event, filename) => {
          if (!filename || filename.includes('config.json')) {
            scheduleReload();
          }
        });
        dirWatcher.on('error', () => {});
      }
    } catch {
      /* fallback to polling */
    }
  }

  setupWatchers();

  // Polling fallback
  pollTimer = setInterval(() => {
    try {
      if (existsSync(configPath)) {
        const mtime = statSync(configPath).mtimeMs;
        if (mtime !== lastMtime) {
          lastMtime = mtime;
          scheduleReload();
        }
      }
    } catch {
      /* ignore poll stat errors */
    }
  }, pollIntervalMs);
  pollTimer.unref();

  // SIGHUP manual reload handler
  const sighupHandler = () => {
    logger.info('pholly-figma-mcp: received SIGHUP, reloading configuration...');
    performReload();
  };
  process.on('SIGHUP', sighupHandler);

  return {
    stop() {
      stopped = true;
      if (debounceTimer) clearTimeout(debounceTimer);
      if (pollTimer) clearInterval(pollTimer);
      if (fileWatcher) {
        try { fileWatcher.close(); } catch {}
      }
      if (dirWatcher) {
        try { dirWatcher.close(); } catch {}
      }
      process.removeListener('SIGHUP', sighupHandler);
    },
    reload: performReload
  };
}
