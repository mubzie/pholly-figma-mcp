import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export function configDir(): string {
  const base = process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
  return join(base, 'pholly-figma-mcp');
}

export function configFilePath(customConfigPath?: string): string {
  if (customConfigPath) {
    return resolve(customConfigPath);
  }
  return join(configDir(), 'config.json');
}

export function tokenFilePath(): string {
  return join(configDir(), 'token');
}

export function pluginTargetDefault(): string {
  return 'pholly-figma-plugin';
}
