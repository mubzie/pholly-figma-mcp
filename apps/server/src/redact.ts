import { createHash } from 'node:crypto';

/**
 * Mask a secret string by showing only an ellipsis followed by the last 4 characters.
 * If the secret has 4 or fewer characters, returns '…' to avoid revealing the entire secret.
 */
export function maskSecret(secret?: string | null): string {
  if (!secret) return '';
  if (secret.startsWith('…')) return secret;
  if (secret.length <= 4) return '…';
  return `…${secret.slice(-4)}`;
}

/**
 * Compute the safe fingerprint (masked last 4) and short SHA-256 prefix for machine comparison.
 */
export function fingerprintSecret(secret?: string | null): { fingerprint: string; sha256Prefix: string } {
  if (!secret) return { fingerprint: '', sha256Prefix: '' };
  return {
    fingerprint: maskSecret(secret),
    sha256Prefix: createHash('sha256').update(secret).digest('hex').slice(0, 8)
  };
}

/**
 * Redact occurrences of known secrets and standard secret patterns from text.
 */
export function redactString(text: string, knownSecrets: (string | undefined | null)[] = []): string {
  if (!text) return text;
  let result = text;
  for (const secret of knownSecrets) {
    if (secret && secret.length >= 3) {
      result = result.replaceAll(secret, maskSecret(secret));
    }
  }

  // Redact common token patterns:
  // OpenAI/Anthropic/generic sk-... keys
  result = result.replace(/sk-[A-Za-z0-9_-]{10,}/g, match => maskSecret(match));
  // Bearer tokens in headers or logs
  result = result.replace(/(Bearer\s+)[A-Za-z0-9._~+/-]{10,}/gi, (_match, prefix) => `${prefix}…`);
  return result;
}

const SENSITIVE_KEY_NAMES = new Set([
  'apikey',
  'api_key',
  'token',
  'secret',
  'authorization',
  'password'
]);

/**
 * Recursively redact secret fields in objects and arrays.
 */
export function redactObject<T>(obj: T, knownSecrets: (string | undefined | null)[] = []): T {
  if (obj === null || obj === undefined) return obj;
  if (typeof obj === 'string') {
    return redactString(obj, knownSecrets) as unknown as T;
  }
  if (typeof obj !== 'object') {
    return obj;
  }
  if (Array.isArray(obj)) {
    return obj.map(item => redactObject(item, knownSecrets)) as unknown as T;
  }

  const result: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(obj as Record<string, unknown>)) {
    const lowerKey = key.toLowerCase();
    // Do not redact ref fields like apiKeyRef
    if (lowerKey === 'apikeyref' || lowerKey.endsWith('ref')) {
      result[key] = val;
    } else if (SENSITIVE_KEY_NAMES.has(lowerKey) && typeof val === 'string') {
      result[key] = maskSecret(val);
    } else {
      result[key] = redactObject(val, knownSecrets);
    }
  }
  return result as T;
}
