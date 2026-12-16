import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createRouterServer } from '../src/api/server.ts';
import { AgentRouterClient } from '../src/client/client.ts';
import { buildCliInvocation, getProviderStatelessCapability } from '../src/providers/invocation.ts';
import { parseClaudeStreamOutput } from '../src/providers/output.ts';
import { prepareRequest } from '../src/runtime/request.ts';

function createTempWorkspace() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lar-stateless-test-')));
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# Project instructions\n');
  return dir;
}

test('buildCliInvocation isolates stateless requests without altering normal mode', () => {
  const claudeNormal = buildCliInvocation('claude', 'hello', 'auto', 'sonnet', 'medium');
  assert.equal(claudeNormal.cmd, 'claude');
  assert.ok(!claudeNormal.args.includes('--safe-mode'));
  assert.ok(!claudeNormal.args.includes('--no-session-persistence'));
  assert.ok(claudeNormal.args.includes('bypassPermissions'));

  const claudeStateless = buildCliInvocation('claude', 'hello', 'auto', 'haiku', 'low', undefined, {
    stateless: true,
    systemPrompt: 'Return JSON only.',
  });
  assert.equal(claudeStateless.cmd, 'claude');
  assert.ok(claudeStateless.args.includes('--safe-mode'));
  assert.ok(claudeStateless.args.includes('--no-session-persistence'));
  assert.ok(claudeStateless.args.includes('--strict-mcp-config'));
  assert.ok(claudeStateless.args.includes('--disable-slash-commands'));
  const toolsIdx = claudeStateless.args.indexOf('--tools');
  assert.equal(claudeStateless.args[toolsIdx + 1], '');
  const sysIdx = claudeStateless.args.indexOf('--system-prompt');
  assert.equal(claudeStateless.args[sysIdx + 1], 'Return JSON only.');

  const codexStateless = buildCliInvocation('codex', 'hello', 'auto', 'gpt-5', 'low', undefined, {
    stateless: true,
    systemPrompt: 'Return JSON only.',
  });
  assert.ok(codexStateless.args.includes('--ephemeral'));
  assert.ok(codexStateless.args.includes('--ignore-user-config'));
  assert.ok(codexStateless.args.includes('--ignore-rules'));
  assert.ok(codexStateless.args.includes('read-only'));
  assert.ok(codexStateless.args.includes('shell_tool'));
  assert.ok(
    codexStateless.args.some((a) => a.startsWith('developer_instructions="Return JSON only."')),
  );

  const agyStateless = buildCliInvocation('agy', 'hello', 'auto', undefined, 'low', undefined, {
    stateless: true,
    systemPrompt: 'Return JSON only.',
  });
  assert.ok(agyStateless.args.includes('--disable-slash-commands'));
  assert.ok(agyStateless.args.includes('--new-project'));
  assert.ok(agyStateless.args.includes('plan'));
  assert.ok(agyStateless.args.includes('--print=Return JSON only.\n\nhello'));
});

test('prepareRequest validates stateless, systemPrompt, and feature fields', () => {
  const dir = createTempWorkspace();
  try {
    const config = {
      pairingToken: 'tok',
      workspaceDir: dir,
      allowedOrigins: [],
    };
    const valid = prepareRequest(
      {
        provider: 'claude',
        prompt: 'optimize',
        systemPrompt: 'JSON only',
        feature: 'video.subtitle-optimize',
        stateless: true,
      },
      config,
    );
    assert.equal(valid.stateless, true);
    assert.equal(valid.feature, 'video.subtitle-optimize');

    assert.throws(
      () =>
        prepareRequest(
          {
            provider: 'claude',
            prompt: 'optimize',
            stateless: true,
            targetFiles: ['a.txt'],
          },
          config,
        ),
      /targetFiles is not supported in stateless mode/,
    );
    assert.throws(
      () =>
        prepareRequest(
          {
            provider: 'claude',
            prompt: 'optimize',
            feature: '   ',
          },
          config,
        ),
      /Invalid feature/,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('stateless /run executes in an isolated temp dir and reports diagnostics without leaking prompt', async () => {
  const workspaceDir = createTempWorkspace();
  const runsFile = path.join(workspaceDir, 'runs.json');
  const calls: Array<{ cmd: string; args: string[]; cwd: string }> = [];

  const server = createRouterServer(
    {
      pairingToken: 'secret-token',
      workspaceDir,
      allowedOrigins: [],
    },
    runsFile,
    async (_runId, cmd, args, cwd) => {
      calls.push({ cmd, args, cwd });
      assert.ok(fs.existsSync(cwd));
      assert.notEqual(fs.realpathSync(cwd), workspaceDir);
      assert.equal(fs.readdirSync(cwd).length, 0);
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          type: 'result',
          result: '{"ok":true}',
          stop_reason: 'end_turn',
          usage: {
            input_tokens: 5,
            cache_creation_input_tokens: 680,
            cache_read_input_tokens: 0,
            output_tokens: 7,
            output_tokens_details: { thinking_tokens: 2 },
          },
        }),
        stderr: '',
        durationMs: 42,
      };
    },
  );

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const client = new AgentRouterClient(`http://127.0.0.1:${address.port}`, 'secret-token');

  try {
    const res = await client.runPrompt({
      provider: 'claude',
      model: 'haiku',
      feature: 'video.subtitle-optimize',
      stateless: true,
      systemPrompt: 'Return valid JSON only.',
      prompt: '{"segments":[{"id":1,"text":"hello"}]}',
    });

    assert.equal(res.ok, true);
    assert.equal(res.stdout, '{"ok":true}');
    assert.deepEqual(res.usage, {
      inputTokens: 685,
      outputTokens: 7,
      cachedInputTokens: 0,
      cacheWriteInputTokens: 680,
      reasoningTokens: 2,
    });
    assert.equal(res.changedFiles, undefined);
    assert.equal(res.documentChanged, undefined);
    assert.deepEqual(res.diagnostics, {
      provider: 'claude',
      model: 'haiku',
      feature: 'video.subtitle-optimize',
      statelessRequested: true,
      statelessSupported: true,
      statelessSupport: 'full',
      systemPromptChars: 'Return valid JSON only.'.length,
      userPromptChars: '{"segments":[{"id":1,"text":"hello"}]}'.length,
      durationMs: 42,
      usage: res.usage,
    });
    assert.equal(calls.length, 1);
    assert.equal(fs.existsSync(calls[0].cwd), false);

    const codexCap = getProviderStatelessCapability('codex');
    assert.equal(codexCap.supported, false);
    assert.equal(codexCap.support, 'partial');
    assert.ok(codexCap.limitation);

    const agyCap = getProviderStatelessCapability('agy');
    assert.equal(agyCap.supported, false);
    assert.equal(agyCap.support, 'partial');
    assert.ok(agyCap.limitation);
  } finally {
    server.close();
    await once(server, 'close');
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  }
});

test('parseClaudeStreamOutput extracts thinking_tokens when present', () => {
  const parsed = parseClaudeStreamOutput(
    JSON.stringify({
      type: 'result',
      result: 'ok',
      usage: {
        input_tokens: 10,
        output_tokens: 5,
        output_tokens_details: { thinking_tokens: 12 },
      },
    }),
    '/w',
  );
  assert.deepEqual(parsed.usage, {
    inputTokens: 10,
    outputTokens: 5,
    reasoningTokens: 12,
  });
});
