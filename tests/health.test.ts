import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createRouterServer } from '../src/api/server.ts';

test('health reports the package version', async () => {
  const server = createRouterServer(
    { workspaceDir: os.tmpdir(), pairingToken: 'test-token' },
    path.join(os.tmpdir(), `agent-router-health-${process.pid}.json`),
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/health`, {
      headers: { 'X-Router-Token': 'test-token' },
    });
    assert.equal(response.status, 200);
    const health = (await response.json()) as { version: string };
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      version: string;
    };
    assert.equal(health.version, pkg.version);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
