import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync
} from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { restrictToOwner } from '../owner-only.js';
import { configFilePath } from '../paths.js';
import { ConfigError } from './errors.js';
import {
  type ConfigFile,
  type LlmProfileConfig,
  validateConfigFile,
  validateProfileName
} from './schema.js';

export const MAX_CONFIG_BYTES = 1024 * 1024; // 1MB

export function readConfigFile(filePath: string = configFilePath()): ConfigFile | null {
  if (!existsSync(filePath)) {
    return null;
  }

  let stat;
  try {
    stat = statSync(filePath);
  } catch (err) {
    throw new ConfigError('CONFIG_FILE_ERROR', `Failed to stat config file at ${filePath}: ${err instanceof Error ? err.message : String(err)}`);
  }

  if (stat.size > MAX_CONFIG_BYTES) {
    throw new ConfigError('CONFIG_FILE_ERROR', `Config file at ${filePath} exceeds 1MB limit (${stat.size} bytes)`);
  }

  try {
    chmodSync(filePath, 0o600);
  } catch {
    /* best effort */
  }
  restrictToOwner(filePath);

  let rawContent: string;
  try {
    rawContent = readFileSync(filePath, 'utf8');
  } catch (err) {
    throw new ConfigError('CONFIG_FILE_ERROR', `Failed to read config file at ${filePath}: ${err instanceof Error ? err.message : String(err)}`);
  }

  if (!rawContent.trim()) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawContent);
  } catch (err) {
    throw new ConfigError('CONFIG_INVALID_JSON', `Failed to parse config JSON at ${filePath}: ${err instanceof Error ? err.message : String(err)}`);
  }

  return validateConfigFile(parsed);
}

/**
 * A backup keeps the shape of the previous config but never a plaintext key,
 * and it is written to a fresh file so a symlink at `<config>.bak` cannot
 * redirect the write.
 */
function writeSanitizedBackup(filePath: string): void {
  const backupPath = `${filePath}.bak`;
  const raw = readFileSync(filePath, 'utf8');
  const scrubbed = raw.replace(/"apiKey"\s*:\s*"(?:[^"\\]|\\.)*"/g, '"apiKey": "<redacted>"');
  try {
    unlinkSync(backupPath);
  } catch {
    /* no existing backup */
  }
  const fd = openSync(backupPath, 'wx', 0o600);
  try {
    writeSync(fd, scrubbed, 0, 'utf8');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  chmodSync(backupPath, 0o600);
  restrictToOwner(backupPath);
}

export interface WriteConfigOptions {
  /** When true, newConfig.llm.profiles replaces the existing profiles instead of merging. */
  replaceProfiles?: boolean;
}

export function writeConfigFile(filePath: string = configFilePath(), newConfig: ConfigFile, options?: WriteConfigOptions): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    /* best effort */
  }

  // Preserve unknown top-level and profile fields if previous config exists
  let existing: ConfigFile | null = null;
  if (existsSync(filePath)) {
    try {
      existing = readConfigFile(filePath);
    } catch {
      // If unparseable, we still backup and proceed to write valid config
    }
    try {
      writeSanitizedBackup(filePath);
    } catch {
      /* best effort backup */
    }
  }

  const mergedProfiles = options?.replaceProfiles
    ? (newConfig.llm?.profiles ?? {})
    : {
        ...existing?.llm?.profiles,
        ...newConfig.llm?.profiles
      };

  const mergedConfig: ConfigFile = {
    ...existing,
    ...newConfig,
    version: 1,
    llm: {
      ...existing?.llm,
      ...newConfig.llm,
      profiles: mergedProfiles
    }
  };

  const json = JSON.stringify(mergedConfig, null, 2) + '\n';
  const tempPath = `${filePath}.tmp.${process.pid}.${randomUUID().slice(0, 8)}`;

  try {
    const fd = openSync(tempPath, 'w', 0o600);
    try {
      writeSync(fd, json, 0, 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    try {
      chmodSync(tempPath, 0o600);
    } catch {
      /* best effort */
    }
    restrictToOwner(tempPath);

    renameSync(tempPath, filePath);
  } catch (err) {
    try {
      if (existsSync(tempPath)) unlinkSync(tempPath);
    } catch {
      /* ignore */
    }
    throw new ConfigError('CONFIG_FILE_ERROR', `Failed to write config atomically to ${filePath}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export function setActiveProfile(filePath: string = configFilePath(), profileName: string): { previous?: string; current: string } {
  const validName = validateProfileName(profileName);
  const existing = readConfigFile(filePath);

  // If profiles exist, verify the requested profile exists
  if (existing?.llm?.profiles && !(validName in existing.llm.profiles)) {
    const available = Object.keys(existing.llm.profiles).join(', ');
    throw new ConfigError('CONFIG_PROFILE_NOT_FOUND', `Profile "${validName}" not found. Available profiles: ${available || 'none'}`);
  }

  const previous = existing?.llm?.active;
  const updated: ConfigFile = {
    ...existing,
    version: 1,
    llm: {
      ...existing?.llm,
      active: validName
    }
  };

  writeConfigFile(filePath, updated);
  return { previous, current: validName };
}

export function updateProfile(
  filePath: string = configFilePath(),
  profileName: string,
  updates: Partial<LlmProfileConfig>,
  replace = false
): { profile: string; updated: LlmProfileConfig } {
  const validName = validateProfileName(profileName);
  const existing = readConfigFile(filePath);

  const existingProfile = existing?.llm?.profiles?.[validName] ?? {};
  const mergedProfile: LlmProfileConfig = replace
    ? updates
    : {
        ...existingProfile,
        ...updates
      };

  const updatedConfig: ConfigFile = {
    ...existing,
    version: 1,
    llm: {
      ...existing?.llm,
      active: existing?.llm?.active ?? validName,
      profiles: {
        ...existing?.llm?.profiles,
        [validName]: mergedProfile
      }
    }
  };

  writeConfigFile(filePath, updatedConfig);
  return { profile: validName, updated: mergedProfile };
}

export function unsetProfile(
  filePath: string = configFilePath(),
  profileName: string,
  fields?: string[]
): void {
  const validName = validateProfileName(profileName);
  const existing = readConfigFile(filePath);
  if (!existing?.llm?.profiles || !(validName in existing.llm.profiles)) {
    throw new ConfigError('CONFIG_PROFILE_NOT_FOUND', `Profile "${validName}" not found.`);
  }

  const profiles = { ...existing.llm.profiles };
  if (!fields || fields.length === 0) {
    delete profiles[validName];
    const newActive = existing.llm.active === validName ? Object.keys(profiles)[0] : existing.llm.active;
    writeConfigFile(filePath, {
      ...existing,
      llm: {
        ...existing.llm,
        active: newActive,
        profiles
      }
    }, { replaceProfiles: true });
  } else {
    const profile = { ...profiles[validName] };
    for (const f of fields) {
      delete profile[f];
    }
    profiles[validName] = profile;
    writeConfigFile(filePath, {
      ...existing,
      llm: {
        ...existing.llm,
        profiles
      }
    });
  }
}
