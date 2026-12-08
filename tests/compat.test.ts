import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { AgentRouterClient } from '../src/client/client.ts';
import { migrateLegacyRun } from '../src/compat/open-studio.ts';
import { createRunStore } from '../src/storage/run-store.ts';
import { createRouterServer } from '../src/api/server.ts';

const result = {
  ok: true,
  provider: 'codex' as const,
  exitCode: 0,
  stdout: 'Done',
  stderr: '',
  durationMs: 1,
};

test('older Open Studio clients keep their slide request and recovery API', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-router-compat-')));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: '@open-studio/web' }));
  fs.mkdirSync(path.join(root, 'local-slides', 'deck'), { recursive: true });
  const file = path.join(root, 'local-slides', 'deck', 'index.tsx');
  fs.writeFileSync(file, 'export default [];');
  const server = createRouterServer(
    {
      workspaceDir: os.tmpdir(),
      pairingToken: 'token',
      allowedOrigins: ['https://open-studio.cc'],
    },
    path.join(root, 'runs.json'),
    async (_id, _command, args, cwd, timeout) => {
      assert.equal(cwd, root);
      assert.equal(timeout, 0);
      assert.equal(args.at(-1), 'Create the deck');
      fs.appendFileSync(file, '\n// Updated');
      return result;
    },
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = `http://127.0.0.1:${address.port}`;
  try {
    const client = new AgentRouterClient(url, 'token');
    const localSlide = { projectDir: root, id: 'deck' };
    const job = await client.startRun({
      provider: 'codex',
      prompt: 'Create the deck',
      localSlide,
      sessionId: 'old-session',
      displayText: 'Create the deck',
    });
    let done = await client.getRun(job.id);
    const deadline = Date.now() + 2000;
    while (done.status === 'running' && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      done = await client.getRun(job.id);
    }
    assert.equal(done.status, 'completed');
    assert.equal(done.result?.documentChanged, true);
    assert.equal((await client.findSlideRun(localSlide))?.id, job.id);
    assert.equal((await client.findRun('slide/deck', root))?.id, job.id);
    const preflight = await fetch(url + '/runs', {
      method: 'OPTIONS',
      headers: { Origin: 'https://open-studio.cc', 'Access-Control-Request-Method': 'POST' },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), 'https://open-studio.cc');
    const blocked = await fetch(url + '/runs', {
      method: 'OPTIONS',
      headers: { Origin: 'https://unrelated.example' },
    });
    assert.equal(blocked.status, 403);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('persisted Slide jobs migrate without running again or losing conversation IDs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-router-migrate-'));
  try {
    const file = path.join(dir, 'runs.json');
    fs.writeFileSync(
      file,
      JSON.stringify([
        {
          id: 'old-run',
          provider: 'codex',
          localSlide: { projectDir: dir, id: 'deck' },
          sessionId: 'old-session',
          displayText: 'A request',
          status: 'completed',
          createdAt: new Date().toISOString(),
          result,
        },
      ]),
    );
    const store = createRunStore(
      file,
      async () => {
        throw Error('Must not execute');
      },
      migrateLegacyRun,
    );
    assert.equal(store.latest('slide/deck', dir)?.id, 'old-run');
    assert.equal(store.get('old-run')?.sessionId, 'old-session');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
