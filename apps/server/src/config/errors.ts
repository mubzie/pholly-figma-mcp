export type ConfigErrorCode =
  | 'CONFIG_INVALID_JSON'
  | 'CONFIG_PROFILE_NOT_FOUND'
  | 'CONFIG_NO_PROFILES'
  | 'CONFIG_MISSING_FIELD'
  | 'CONFIG_BAD_URL'
  | 'CONFIG_INSECURE_HTTP'
  | 'CONFIG_KEY_MISSING'
  | 'CONFIG_KEY_UNAVAILABLE'
  | 'CONFIG_FILE_ERROR'
  | 'PROVIDER_UNREACHABLE'
  | 'PROVIDER_AUTH'
  | 'PROVIDER_ERROR'
  | 'USAGE_ERROR'
  | 'TOKEN_MODE'
  | 'MISMATCH';

export function exitCodeFor(code: ConfigErrorCode): number {
  if (code === 'USAGE_ERROR') {
    return 2;
  }
  if (code === 'PROVIDER_UNREACHABLE' || code === 'PROVIDER_AUTH' || code === 'PROVIDER_ERROR') {
    return 3;
  }
  return 1;
}

export class ConfigError extends Error {
  readonly code: ConfigErrorCode;
  readonly exitCode: number;
  readonly details?: Record<string, unknown>;

  constructor(code: ConfigErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'ConfigError';
    this.code = code;
    this.details = details;
    this.exitCode = exitCodeFor(code);
    Object.setPrototypeOf(this, new.target.prototype);
  }
}
