import test from 'node:test';
import assert from 'node:assert/strict';
import { maskSecret, fingerprintSecret, redactString, redactObject } from './redact.js';

test('maskSecret masks keys correctly', () => {
  assert.equal(maskSecret(''), '');
  assert.equal(maskSecret(null), '');
  assert.equal(maskSecret(undefined), '');
  assert.equal(maskSecret('abc'), '…');
  assert.equal(maskSecret('abcd'), '…');
  assert.equal(maskSecret('abcde'), '…bcde');
  assert.equal(maskSecret('sk-proj-1234567890abcdef'), '…cdef');
  assert.equal(maskSecret('…cdef'), '…cdef');
});

test('fingerprintSecret returns masked fingerprint and sha256 prefix', () => {
  const fp = fingerprintSecret('sk-proj-1234567890abcdef');
  assert.equal(fp.fingerprint, '…cdef');
  assert.equal(fp.sha256Prefix.length, 8);
  assert.match(fp.sha256Prefix, /^[0-9a-f]{8}$/);
});

test('redactString removes known secrets and sk- tokens', () => {
  const key = 'my-super-secret-key-12345';
  const text = `Failed to connect with key ${key} at https://example.com`;
  const redacted = redactString(text, [key]);
  assert.equal(redacted.includes(key), false);
  assert.match(redacted, /…2345/);

  const textWithSk = 'Error: invalid token sk-1234567890abcdef1234';
  const redactedSk = redactString(textWithSk);
  assert.equal(redactedSk.includes('sk-1234567890abcdef1234'), false);
  assert.match(redactedSk, /…1234/);
});

test('redactObject recursively masks sensitive keys while preserving refs', () => {
  const data = {
    user: 'alice',
    llm: {
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-abcdef123456',
      apiKeyRef: 'keychain:openai'
    },
    tokens: ['secret-token-1234', 'another-secret-5678']
  };
  const redacted = redactObject(data);
  assert.equal(redacted.user, 'alice');
  assert.equal(redacted.llm.baseUrl, 'https://api.openai.com/v1');
  assert.equal(redacted.llm.apiKey, '…3456');
  assert.equal(redacted.llm.apiKeyRef, 'keychain:openai');
  assert.equal(redacted.tokens[0], 'secret-token-1234');
});
