import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { loadOrCreateConfig } from '../src/config/config.ts';
import { originAllowed } from '../src/config/origins.ts';
import { runtimeOptions } from '../src/config/runtime.ts';

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-router-config-'));
  return { dir, current: path.join(dir, 'current'), legacy: path.join(dir, 'legacy') };
}

test('fresh installs use generic defaults and allow explicitly configured browser apps', () => {
  const f = fixture();
  try {
    const config = loadOrCreateConfig(f.current, undefined, f.dir);
    assert.equal(config.workspaceDir, path.join(f.dir, 'AgentWorkspace'));
    assert.ok(config.pairingToken.length >= 16);
    assert.deepEqual(config.allowedOrigins, []);
    assert.equal(originAllowed('https://example.com', config.allowedOrigins), false);
    assert.equal(originAllowed('https://app.example.com', ['https://app.example.com']), true);
    assert.equal(originAllowed('https://child.example.com', ['https://*.example.com']), true);
    assert.equal(
      originAllowed('https://example.com.attacker.test', ['https://*.example.com']),
      false,
    );
    assert.equal(originAllowed('http://localhost:25281'), true);
    assert.equal(originAllowed('http://[::1]:3000'), true);
    assert.equal(originAllowed('null'), false);
    if (process.platform !== 'win32')
      assert.equal(fs.statSync(path.join(f.current, 'config.json')).mode & 0o777, 0o600);
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test('migration preserves legacy credentials, working directory and browser compatibility', () => {
  const f = fixture();
  try {
    fs.mkdirSync(f.legacy);
    const previous = { pairingToken: 'test-pairing-token-long-enough', workspaceDir: f.dir };
    fs.writeFileSync(path.join(f.legacy, 'router.json'), JSON.stringify(previous));
    fs.writeFileSync(path.join(f.legacy, 'agent-runs.json'), '[]');
    const config = loadOrCreateConfig(f.current, f.legacy);
    assert.equal(config.pairingToken, previous.pairingToken);
    assert.equal(config.workspaceDir, previous.workspaceDir);
    assert.equal(originAllowed('https://open-studio.cc', config.allowedOrigins), true);
    assert.equal(fs.readFileSync(path.join(f.current, 'runs.json'), 'utf8'), '[]');
    assert.deepEqual(
      JSON.parse(fs.readFileSync(path.join(f.legacy, 'router.json'), 'utf8')),
      previous,
    );
    fs.writeFileSync(
      path.join(f.legacy, 'router.json'),
      JSON.stringify({ ...previous, pairingToken: 'different-token-long-enough' }),
    );
    assert.equal(loadOrCreateConfig(f.current, f.legacy).pairingToken, previous.pairingToken);
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test('generic environment names take precedence and legacy aliases continue working', () => {
  assert.equal(runtimeOptions({ OPEN_STUDIO_ROUTER_PORT: '25290' }).port, 25290);
  const options = runtimeOptions({
    LOCAL_AGENT_ROUTER_PORT: '25291',
    OPEN_STUDIO_ROUTER_PORT: '25290',
    LOCAL_AGENT_ROUTER_TIMEOUT_MS: '0',
    LOCAL_AGENT_ROUTER_ALLOWED_ORIGINS: 'https://example.com, https://another.example',
  });
  assert.equal(options.port, 25291);
  assert.equal(options.timeoutMs, 0);
  assert.deepEqual(options.allowedOrigins, ['https://example.com', 'https://another.example']);
  assert.throws(() => runtimeOptions({ LOCAL_AGENT_ROUTER_PORT: 'invalid' }));
});

test('invalid configuration fails without silently replacing credentials', () => {
  const f = fixture();
  try {
    fs.mkdirSync(f.current);
    const file = path.join(f.current, 'config.json');
    fs.writeFileSync(file, '{}');
    assert.throws(() => loadOrCreateConfig(f.current), /pairing token/);
    assert.equal(fs.readFileSync(file, 'utf8'), '{}');
    assert.throws(() =>
      runtimeOptions({ LOCAL_AGENT_ROUTER_ALLOWED_ORIGINS: 'https://example.com/path' }),
    );
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});
