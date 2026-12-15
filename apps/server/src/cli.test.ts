import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dispatchCli, parseCliArgs, runSetupCommand } from './cli.js';
import { withConfigHome, withFakeFetch, createFakeKeychain } from './test-scaffolding.js';

test('a help flag never runs the command it is attached to', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pholly-help-'));
  const cwd = process.cwd();
  try {
    process.chdir(dir);
    assert.equal(runSetupCommand(['--help']), 0);
    assert.equal(existsSync(join(dir, 'pholly-figma-plugin')), false);
    for (const argv of [['doctor', '--help'], ['config', '--help']]) {
      const result = await dispatchCli(argv);
      assert.equal(result.handled, true);
      assert.equal(result.exitCode, 0);
    }
  } finally {
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('parseCliArgs extracts global options and positional commands', () => {
  const parsed = parseCliArgs(['--config', '/etc/pholly.json', 'config', 'path']);
  assert.equal(parsed.command, 'config');
  assert.deepEqual(parsed.subArgs, ['path']);
  assert.equal(parsed.options.configPath, '/etc/pholly.json');
  assert.equal('quiet' in parsed.options, false);
  assert.equal(parsed.options.noColor, false);
  assert.equal(parseCliArgs(['--quiet', 'config', 'path']).command, '--quiet');
});

test('--quiet is rejected as an unknown option', async () => {
  const result = await dispatchCli(['--quiet']);
  assert.equal(result.handled, true);
  assert.equal(result.exitCode, 2);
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

import { join } from 'node:path';
import { writeConfigFile } from './config/store.js';
import { createConfigState } from './config/watch.js';

test('CFG-003 regression: dispatchCli returns options and serve passes configPath through', async () => {
  // dispatchCli('serve --config X') must return handled:false with options.configPath set
  const serveResult = await dispatchCli(['--config', '/tmp/team.json', 'serve']);
  assert.equal(serveResult.handled, false);
  assert.equal(serveResult.options.configPath, '/tmp/team.json');

  // No command also returns options
  const bareResult = await dispatchCli(['--config', '/tmp/other.json']);
  assert.equal(bareResult.handled, false);
  assert.equal(bareResult.options.configPath, '/tmp/other.json');

  // Handled commands also return options
  const helpResult = await dispatchCli(['--config', '/tmp/ignored.json', '--help']);
  assert.equal(helpResult.handled, true);
  assert.equal(helpResult.options.configPath, '/tmp/ignored.json');
});

test('CFG-003 regression: createConfigState with custom path loads that file', async () => {
  await withConfigHome(async dir => {
    const customPath = join(dir, 'custom-team-config.json');

    // Write a config with a distinctive model name to tell it apart from the home default
    writeConfigFile(customPath, {
      version: 1,
      llm: {
        active: 'team',
        profiles: {
          team: {
            baseUrl: 'http://127.0.0.1:11434/v1',
            model: 'custom-team-model-42'
          }
        }
      }
    });

    const state = createConfigState(customPath);
    assert.equal(state.current?.model, 'custom-team-model-42',
      'createConfigState must load the model from the custom path');
    assert.equal(state.configPath, customPath,
      'configPath must reflect the custom file');
  });
});
