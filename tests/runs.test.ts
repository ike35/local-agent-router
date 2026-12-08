import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { AgentRouterClient } from '../src/client/client.ts';
import type { RouterStartRunRequest } from '../src/client/protocol.ts';
import { createRunStore } from '../src/storage/run-store.ts';
import { createRouterServer } from '../src/api/server.ts';
import { resolveWorkspace } from '../src/runtime/workspace.ts';

const result = {
  ok: true,
  provider: 'codex' as const,
  exitCode: 0,
  stdout: 'Finished',
  stderr: '',
  durationMs: 1,
};
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
function fixture() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-router-runs-')));
  const file = path.join(dir, 'report.md');
  fs.writeFileSync(file, 'Initial report');
  return {
    dir,
    file,
    request: {
      provider: 'codex',
      prompt: 'Write a report progressively',
      workspaceDir: dir,
      targetFiles: ['report.md'],
      scope: 'report/example',
      timeoutMs: 0,
      sessionId: 's-test',
      displayText: 'Write a report',
    } satisfies RouterStartRunRequest,
  };
}

test('generic background job works without app scaffolding and survives client disconnect', async () => {
  const f = fixture();
  let finish!: () => void;
  let calls = 0;
  let markStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  const server = createRouterServer(
    { workspaceDir: os.tmpdir(), pairingToken: 'test-token' },
    path.join(f.dir, 'jobs.json'),
    async (_id, _command, args, cwd, timeout) => {
      calls++;
      assert.equal(cwd, fs.realpathSync(f.dir));
      assert.equal(timeout, 0);
      assert.match(args.at(-1)!, /Write a report progressively/);
      assert.doesNotMatch(args.at(-1)!, /OpenSlide|Open Studio/);
      fs.writeFileSync(f.file, 'First section');
      markStarted();
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      fs.appendFileSync(f.file, '\nNext section saved in the same task');
      return result;
    },
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = `http://127.0.0.1:${address.port}`;
  try {
    const first = new AgentRouterClient(url, 'test-token');
    const job = await first.startRun(f.request);
    assert.equal(job.status, 'running');
    await started;
    assert.equal(fs.readFileSync(f.file, 'utf8'), 'First section');
    await assert.rejects(first.startRun(f.request), /already has an active/);
    const reconnected = new AgentRouterClient(url, 'test-token');
    assert.equal((await reconnected.findRun(f.request.scope, f.request.workspaceDir))?.id, job.id);
    finish();
    await settle();
    let done = await reconnected.getRun(job.id);
    const deadline = Date.now() + 2000;
    while (done.status === 'running' && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      done = await reconnected.getRun(job.id);
    }
    assert.equal(done.status, 'completed');
    assert.equal(done.sessionId, f.request.sessionId);
    assert.deepEqual(done.result?.changedFiles, ['report.md']);
    assert.equal(done.result?.documentChanged, true);
    assert.equal(calls, 1);
    const restored = createRunStore(path.join(f.dir, 'jobs.json'), async () => {
      throw Error('must not rerun');
    });
    assert.equal(restored.latest(f.request.scope, f.request.workspaceDir)?.status, 'completed');
  } finally {
    finish?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test('stop aborts a server-owned job; failures and interrupted tasks remain recoverable', async () => {
  const f = fixture();
  try {
    const jobsFile = path.join(f.dir, 'jobs.json');
    const jobs = createRunStore(
      jobsFile,
      async (_request, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(Error('Stopped')), { once: true });
        }),
    );
    const job = jobs.start(f.request);
    await settle();
    const restored = createRunStore(jobsFile, async () => result);
    assert.equal(restored.get(job.id)?.status, 'failed');
    assert.match(restored.get(job.id)?.result?.stderr ?? '', /restarted/);
    assert.equal(jobs.stop(job.id), true);
    await settle();
    assert.equal(jobs.get(job.id)?.status, 'failed');
    assert.equal(jobs.get(job.id)?.result?.stderr, 'Stopped');
    const failed = createRunStore(jobsFile, async () => {
      throw Error('CLI unavailable');
    });
    const retry = failed.start(f.request);
    await settle();
    assert.equal(failed.get(retry.id)?.result?.stderr, 'CLI unavailable');
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test('workspace tracking supports new files and rejects traversal and symlink escapes', () => {
  const f = fixture();
  try {
    assert.equal(resolveWorkspace(f.request, f.dir).files.get('report.md'), f.file);
    assert.equal(resolveWorkspace({ targetFiles: ['new/nested.txt'] }, f.dir).files.size, 1);
    assert.throws(() => resolveWorkspace({ targetFiles: ['../other'] }, f.dir), /outside/);
    fs.unlinkSync(f.file);
    fs.symlinkSync(os.tmpdir(), f.file);
    assert.throws(() => resolveWorkspace(f.request, f.dir), /outside/);
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test('legacy requests preserve token checks, read-only permissions, workspace and timeout', async () => {
  const f = fixture();
  const server = createRouterServer(
    { workspaceDir: f.dir, pairingToken: 'test-token' },
    path.join(f.dir, 'jobs.json'),
    async (_id, command, args, cwd, timeout) => {
      assert.equal(command, 'codex');
      assert.ok(args.includes('read-only'));
      assert.equal(cwd, f.dir);
      assert.equal(timeout, 300_000);
      return result;
    },
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = `http://127.0.0.1:${address.port}`;
  try {
    const unauthorized = new AgentRouterClient(url, 'wrong-token');
    await assert.rejects(
      unauthorized.findRun(f.request.scope, f.request.workspaceDir),
      /pairing token/,
    );
    const empty = await fetch(`${url}/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Router-Token': 'test-token' },
      body: JSON.stringify({ provider: 'codex', prompt: '' }),
    });
    assert.equal(empty.status, 400);
    const client = new AgentRouterClient(url, 'test-token');
    const response = await client.runPrompt({
      provider: 'codex',
      prompt: 'Explain only',
      permissionMode: 'supervised',
    });
    assert.equal(response.ok, true);
    assert.equal(response.documentChanged, undefined);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test('generic background requests respect permissions, track created and deleted files, and reject invalid options', async () => {
  const f = fixture();
  let calls = 0;
  const server = createRouterServer(
    { workspaceDir: f.dir, pairingToken: 'token' },
    path.join(f.dir, 'jobs.json'),
    async (_id, _command, args, cwd, timeout) => {
      calls++;
      assert.ok(args.includes('read-only'));
      assert.equal(timeout, 1000);
      fs.unlinkSync(path.join(cwd, 'report.md'));
      fs.writeFileSync(path.join(cwd, 'created.txt'), 'Created');
      return result;
    },
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const client = new AgentRouterClient(`http://127.0.0.1:${address.port}`, 'token');
  try {
    await assert.rejects(
      client.startRun({ provider: 'codex', prompt: 'Check', timeoutMs: -1 }),
      /timeoutMs/,
    );
    await assert.rejects(
      client.startRun({ provider: 'codex', prompt: 'Check', targetFiles: ['../outside'] }),
      /outside/,
    );
    assert.equal(calls, 0);
    const job = await client.startRun({
      provider: 'codex',
      prompt: 'Check files',
      permissionMode: 'supervised',
      timeoutMs: 1000,
      targetFiles: ['report.md', 'created.txt'],
    });
    assert.ok(job.scope);
    let done = await client.getRun(job.id);
    const deadline = Date.now() + 2000;
    while (done.status === 'running' && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      done = await client.getRun(job.id);
    }
    assert.equal(done.status, 'completed');
    assert.deepEqual(done.result?.changedFiles, ['report.md', 'created.txt']);
    assert.equal(done.sessionId, '');
    assert.equal(done.displayText, 'Check files');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test('scope locks are isolated by workspace', async () => {
  const first = fixture();
  const second = fixture();
  const pending: (() => void)[] = [];
  try {
    const store = createRunStore(path.join(first.dir, 'jobs.json'), async () => {
      await new Promise<void>((resolve) => pending.push(resolve));
      return result;
    });
    const a = store.start(first.request);
    const b = store.start(second.request);
    assert.notEqual(a.id, b.id);
    assert.throws(() => store.start(first.request), /scope already has/);
    assert.equal(store.latest(first.request.scope, first.dir)?.id, a.id);
    assert.equal(store.latest(second.request.scope, second.dir)?.id, b.id);
    await settle();
    for (const finish of pending) finish();
    await settle();
  } finally {
    fs.rmSync(first.dir, { recursive: true, force: true });
    fs.rmSync(second.dir, { recursive: true, force: true });
  }
});
