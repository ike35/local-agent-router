import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { readClaudeModels } from '../src/providers/catalog.ts';

function claudeHome(settings?: unknown) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-router-claude-'));
  const configDir = path.join(dir, '.claude');
  fs.mkdirSync(configDir);
  if (settings !== undefined) {
    fs.writeFileSync(path.join(configDir, 'settings.json'), JSON.stringify(settings));
  }
  const ids = (env: NodeJS.ProcessEnv = {}) => readClaudeModels(env, dir).map((m) => m.id);
  return { dir, ids };
}

test('claude models fall back to the built-in aliases without settings', () => {
  const home = claudeHome();
  try {
    assert.deepEqual(home.ids(), ['fable', 'opus', 'sonnet', 'haiku']);
  } finally {
    fs.rmSync(home.dir, { recursive: true, force: true });
  }
});

test('claude availableModels restricts and orders the list', () => {
  const home = claudeHome({ availableModels: ['sonnet', 'claude-opus-5-5'] });
  try {
    assert.deepEqual(home.ids(), ['sonnet', 'claude-opus-5-5']);
  } finally {
    fs.rmSync(home.dir, { recursive: true, force: true });
  }
});

test('claude configured model and env extras are appended without duplicates', () => {
  const home = claudeHome({ model: 'claude-sonnet-5' });
  try {
    assert.deepEqual(home.ids({ LOCAL_AGENT_ROUTER_CLAUDE_MODELS: 'opus, claude-fable-5-2' }), [
      'fable',
      'opus',
      'sonnet',
      'haiku',
      'claude-sonnet-5',
      'claude-fable-5-2',
    ]);
  } finally {
    fs.rmSync(home.dir, { recursive: true, force: true });
  }
});

test('claude ignores a malformed settings file', () => {
  const home = claudeHome();
  try {
    fs.writeFileSync(path.join(home.dir, '.claude', 'settings.json'), '{not json');
    assert.deepEqual(home.ids(), ['fable', 'opus', 'sonnet', 'haiku']);
  } finally {
    fs.rmSync(home.dir, { recursive: true, force: true });
  }
});
