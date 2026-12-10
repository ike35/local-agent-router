import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseClaudeStreamOutput, parseCodexJsonOutput } from '../src/providers/output.ts';

const lines = (...events: unknown[]) => events.map((e) => JSON.stringify(e)).join('\n');

test('claude stream output yields tool steps and the final result', () => {
  const out = lines(
    { type: 'system', subtype: 'init' },
    {
      type: 'assistant',
      message: {
        content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: '/w/a.txt' } }],
      },
    },
    {
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'hi' }] },
    },
    {
      type: 'assistant',
      message: {
        content: [{ type: 'tool_use', id: 't2', name: 'Edit', input: { file_path: '/w/b.txt' } }],
      },
    },
    {
      type: 'user',
      message: {
        content: [{ type: 'tool_result', tool_use_id: 't2', is_error: true, content: 'no' }],
      },
    },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'done' }] } },
    { type: 'result', is_error: false, result: 'done' },
  );
  const parsed = parseClaudeStreamOutput(out, '/w');
  assert.equal(parsed.text, 'done');
  assert.deepEqual(parsed.steps, [
    { id: 't1', title: 'Read', detail: 'a.txt', status: 'done' },
    { id: 't2', title: 'Edit', detail: 'b.txt', status: 'error' },
  ]);
  assert.equal(parsed.errorText, undefined);
});

test('claude output that is not stream JSON is returned unchanged', () => {
  assert.deepEqual(parseClaudeStreamOutput('plain text', '/w'), { text: 'plain text', steps: [] });
});

test('codex json output yields command steps and the last agent message', () => {
  const out = lines(
    { type: 'thread.started', thread_id: 'x' },
    { type: 'item.completed', item: { id: 'i0', type: 'agent_message', text: 'working' } },
    {
      type: 'item.started',
      item: {
        id: 'i1',
        type: 'command_execution',
        command: "/bin/zsh -lc 'cat a.txt'",
        status: 'in_progress',
      },
    },
    {
      type: 'item.completed',
      item: {
        id: 'i1',
        type: 'command_execution',
        command: "/bin/zsh -lc 'cat a.txt'",
        exit_code: 0,
        status: 'completed',
      },
    },
    { type: 'item.completed', item: { id: 'i2', type: 'agent_message', text: 'hi' } },
    { type: 'turn.completed' },
  );
  const parsed = parseCodexJsonOutput(out, '/w');
  assert.equal(parsed.text, 'hi');
  assert.deepEqual(parsed.steps, [
    { id: 'i1', title: 'Run command', detail: 'cat a.txt', status: 'done' },
  ]);
});

test('codex failed turn reports an error', () => {
  const parsed = parseCodexJsonOutput(
    lines({ type: 'turn.failed', error: { message: 'boom' } }),
    '/w',
  );
  assert.equal(parsed.errorText, 'boom');
});

test('malformed events never throw', () => {
  const claude = lines(
    {
      type: 'assistant',
      message: { content: [null, 'x', { type: 'tool_use', id: 't', name: 'Read', input: 'bad' }] },
    },
    { type: 'user', message: 'not an object' },
    { type: 'result', result: 42 },
  );
  assert.doesNotThrow(() => parseClaudeStreamOutput(`${claude}\n{broken`, '/w'));
  const codex = lines(
    { type: 'item.completed', item: null },
    { type: 'item.completed', item: { id: 'a', type: 'file_change', changes: 'nope' } },
    { type: 'item.completed', item: { id: 'b', type: 'command_execution' } },
    { type: 'turn.failed', error: 'plain string' },
  );
  assert.doesNotThrow(() => parseCodexJsonOutput(`${codex}\n{broken`, '/w'));
});
