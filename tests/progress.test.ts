import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createRouterServer } from '../src/api/server.ts';
import { AgentRouterClient } from '../src/client/client.ts';
import type { RouterRunProgress } from '../src/client/protocol.ts';

test('one-shot runs stream activity and keep the JSON response compatible', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-router-progress-'));
  const server = createRouterServer(
    { workspaceDir: dir, pairingToken: 'test-token' },
    path.join(dir, 'runs.json'),
    async (_id, _cmd, _args, _cwd, _timeout, _signal, onActivity) => {
      onActivity?.('stdout');
      return { exitCode: 0, stdout: 'Done', stderr: '', durationMs: 5 };
    },
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  try {
    const client = new AgentRouterClient(`http://127.0.0.1:${address.port}`, 'test-token');
    const events: RouterRunProgress[] = [];
    const streamed = await client.runPrompt(
      { provider: 'codex', prompt: 'Say hello' },
      undefined,
      (event) => events.push(event),
    );
    assert.equal(streamed.stdout, 'Done');
    assert.deepEqual(
      events.map((event) => event.type),
      ['started', 'activity'],
    );
    assert.equal(events[1]?.stream, 'stdout');
    const plain = await client.runPrompt({ provider: 'codex', prompt: 'Say hello' });
    assert.equal(plain.stdout, 'Done');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
