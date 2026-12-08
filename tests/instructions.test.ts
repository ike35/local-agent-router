import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { AgentRouterClient } from '../src/client/client.ts';
import { createRouterServer } from '../src/api/server.ts';
import { createInstructionStore } from '../src/storage/instruction-store.ts';

const result = {
  ok: true,
  provider: 'codex' as const,
  exitCode: 0,
  stdout: 'Done',
  stderr: '',
  durationMs: 1,
};

test('caller instructions persist privately and each task keeps an immutable prompt snapshot', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-router-instructions-')));
  let complete!: () => void;
  let markStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  let received = '';
  const server = createRouterServer(
    { workspaceDir: dir, pairingToken: 'token' },
    path.join(dir, 'runs.json'),
    async (_id, _command, args) => {
      received = args.at(-1)!;
      markStarted();
      await new Promise<void>((resolve) => {
        complete = resolve;
      });
      return result;
    },
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = `http://127.0.0.1:${address.port}`;
  const client = new AgentRouterClient(url, 'token');
  try {
    const unauthorized = new AgentRouterClient(url, 'wrong-token');
    await assert.rejects(
      unauthorized.saveInstructions('app/writer', 'Secret instructions'),
      /pairing token/,
    );
    const saved = await client.saveInstructions('app/writer', 'Write one section at a time.');
    assert.equal((await client.getInstructions('app/writer')).text, saved.text);
    const restored = createInstructionStore(path.join(dir, 'instructions.json'));
    assert.equal(restored.get('app/writer')?.text, saved.text);
    const job = await client.startRun({
      provider: 'codex',
      prompt: 'Make a report.',
      instructionId: saved.id,
      scope: 'report',
    });
    await started;
    await client.saveInstructions(saved.id, 'Different instructions for future tasks.');
    assert.equal(received, 'Write one section at a time.\n\nMake a report.');
    const persisted = JSON.parse(fs.readFileSync(path.join(dir, 'runs.json'), 'utf8'));
    assert.equal(persisted[0].request.prompt, received);
    assert.equal(persisted[0].request.instructionId, 'app/writer');
    assert.equal('request' in (await client.getRun(job.id)), false);
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(path.join(dir, 'instructions.json')).mode & 0o777, 0o600);
      assert.equal(fs.statSync(path.join(dir, 'runs.json')).mode & 0o777, 0o600);
    }
    await client.deleteInstructions(saved.id);
    await assert.rejects(
      client.startRun({ provider: 'codex', prompt: 'Next', instructionId: saved.id }),
      /Instructions not found/,
    );
    complete();
    let finished = await client.getRun(job.id);
    const deadline = Date.now() + 2000;
    while (finished.status === 'running' && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      finished = await client.getRun(job.id);
    }
    assert.equal(finished.status, 'completed');
    assert.equal(finished.instructionId, saved.id);
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(dir, 'runs.json'), 'utf8'))[0].request.prompt,
      received,
    );
  } finally {
    complete?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('instructions are dynamic data and no product prompt is shipped in the compatibility adapter', () => {
  const adapter = fs.readFileSync(new URL('../src/compat/open-studio.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(adapter, /slideTaskPrompt|page by page|Local OpenSlide File Editing/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-router-instructions-'));
  try {
    const store = createInstructionStore(path.join(dir, 'instructions.json'));
    assert.throws(() => store.save('empty', '   '));
    assert.throws(() => store.save('', 'Content'));
    assert.equal(store.get('unknown'), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
