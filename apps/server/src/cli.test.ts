import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchCli, parseCliArgs } from './cli.js';
import { withConfigHome, withFakeFetch, createFakeKeychain } from './test-scaffolding.js';

test('parseCliArgs extracts global options and positional commands', () => {
  const parsed = parseCliArgs(['--config', '/etc/pholly.json', '--quiet', 'config', 'path']);
  assert.equal(parsed.command, 'config');
  assert.deepEqual(parsed.subArgs, ['path']);
  assert.equal(parsed.options.configPath, '/etc/pholly.json');
  assert.equal(parsed.options.quiet, true);
  assert.equal(parsed.options.noColor, false);
});

test('config path prints default and custom paths', async () => {
  await withConfigHome(async dir => {
    let output = '';
    const originalLog = console.log;
    console.log = (msg: unknown) => { output += `${String(msg)}\n`; };
    try {
      const res = await dispatchCli(['config', 'path']);
      assert.equal(res.handled, true);
      assert.equal(res.exitCode, 0);
      assert.match(output.trim(), /pholly-figma-mcp\/config\.json$/);

      output = '';
      const customRes = await dispatchCli(['--config', '/custom/path/c.json', 'config', 'path']);
      assert.equal(customRes.handled, true);
      assert.equal(customRes.exitCode, 0);
      assert.equal(output.trim(), '/custom/path/c.json');
    } finally {
      console.log = originalLog;
    }
  });
});

test('cli returns exit code 2 on usage error', async () => {
  let errOutput = '';
  const originalErr = console.error;
  console.error = (msg: unknown) => { errOutput += `${String(msg)}\n`; };
  try {
    const res = await dispatchCli(['unknown-command']);
    assert.equal(res.handled, true);
    assert.equal(res.exitCode, 2);
    assert.match(errOutput, /Unknown command/);
  } finally {
    console.error = originalErr;
  }
});

test('test scaffolding helpers behave as expected', async () => {
  // Test fake fetch
  const fakeResponse = new Response(JSON.stringify({ data: 'ok' }), { status: 200 });
  await withFakeFetch(async () => fakeResponse, async () => {
    const res = await fetch('https://example.com/api');
    assert.equal(res.status, 200);
    const body = await res.json() as { data: string };
    assert.equal(body.data, 'ok');
  });

  // Test fake keychain
  const keychain = createFakeKeychain();
  assert.equal(await keychain.getSecret('svc', 'acct'), null);
  await keychain.setSecret('svc', 'acct', 'my-pass');
  assert.equal(await keychain.getSecret('svc', 'acct'), 'my-pass');
  assert.equal(await keychain.deleteSecret('svc', 'acct'), true);
  assert.equal(await keychain.getSecret('svc', 'acct'), null);
});
