import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  AGENT_EFFORTS,
  type AgentEffort,
  type AgentModelOption,
  type AgentProviderId,
  type RouterProviderStatus,
} from '../client/protocol.ts';

const execFileAsync = promisify(execFile);

const PROVIDERS: { id: AgentProviderId; name: string; cliCommand: string }[] = [
  { id: 'claude', name: 'Claude Code', cliCommand: 'claude' },
  { id: 'codex', name: 'Codex', cliCommand: 'codex' },
  { id: 'agy', name: 'Antigravity', cliCommand: 'agy' },
];

async function detectCli(cmd: string): Promise<boolean> {
  try {
    await execFileAsync(process.platform === 'win32' ? 'where' : 'which', [cmd], { timeout: 1500 });
    return true;
  } catch {
    return false;
  }
}

const CLAUDE_EFFORTS: AgentEffort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
// Claude Code has no command or file that lists models, so these are the documented aliases.
// Each alias resolves to the latest matching model for the user's account and provider.
const CLAUDE_BUILTIN_MODELS: AgentModelOption[] = [
  { id: 'fable', label: 'Fable', efforts: CLAUDE_EFFORTS },
  { id: 'opus', label: 'Opus', efforts: CLAUDE_EFFORTS },
  { id: 'sonnet', label: 'Sonnet', efforts: CLAUDE_EFFORTS },
  { id: 'haiku', label: 'Haiku', efforts: CLAUDE_EFFORTS },
];

const CODEX_DEFAULT_MODEL: AgentModelOption = {
  id: '',
  label: 'Default',
  efforts: ['low', 'medium', 'high'],
};

const AGY_EFFORTS: AgentEffort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
const AGY_DEFAULT_MODEL: AgentModelOption = {
  id: '',
  label: 'Default',
  efforts: AGY_EFFORTS,
};
const MODELS_CACHE_TTL_MS = 5 * 60 * 1000;
const SUFFIX_EFFORT_RE = /-(low|medium|high|xhigh|max)$/i;
const LABEL_EFFORT_RE = /\s*\((?:Low|Medium|High|XHigh|Max)\)\s*$/i;

let agyModelsCache: {
  expiresAt: number;
  models: AgentModelOption[];
  variants: Map<string, string>;
} | null = null;

export function isAgentEffort(v: unknown): v is AgentEffort {
  return typeof v === 'string' && (AGENT_EFFORTS as readonly string[]).includes(v);
}

function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  const noAnsi = text.replace(/\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g, '');
  const segments = noAnsi.split('\r');
  return segments[segments.length - 1] ?? '';
}

function parseAgyModelsWithVariants(output: string): {
  models: AgentModelOption[];
  variants: Map<string, string>;
} {
  const models: AgentModelOption[] = [];
  const byId = new Map<string, AgentModelOption>();
  const variants = new Map<string, string>();

  for (const rawLine of output.split('\n')) {
    const line = stripAnsi(rawLine).trim();
    if (!line || line.startsWith('Fetching available models')) continue;
    const match = /^([a-z0-9][a-z0-9._-]+)(?:\t|\s{2,})(.+)$/i.exec(line);
    if (!match) continue;
    const [, rawId, rawLabel] = match;
    const suffixMatch = SUFFIX_EFFORT_RE.exec(rawId);

    if (suffixMatch) {
      const effort = suffixMatch[1].toLowerCase() as AgentEffort;
      const baseId = rawId.slice(0, -suffixMatch[0].length);
      const baseLabel = rawLabel.replace(LABEL_EFFORT_RE, '').trim();
      variants.set(`${baseId}:${effort}`, rawId);

      let existing = byId.get(baseId);
      if (!existing) {
        existing = { id: baseId, label: baseLabel, efforts: [] };
        byId.set(baseId, existing);
        models.push(existing);
      }
      if (!existing.efforts.includes(effort)) {
        existing.efforts.push(effort);
        existing.efforts.sort((a, b) => AGENT_EFFORTS.indexOf(a) - AGENT_EFFORTS.indexOf(b));
      }
      continue;
    }

    if (byId.has(rawId)) continue;
    const option: AgentModelOption = {
      id: rawId,
      label: rawLabel.trim(),
      efforts: AGY_EFFORTS,
    };
    byId.set(rawId, option);
    models.push(option);
  }
  return { models, variants };
}

export function resolveAgyModelChoice(
  model: string | null,
  effort: AgentEffort | null,
  variants: Map<string, string>,
): { model: string | null; effort: AgentEffort | null } {
  if (!model) return { model: null, effort };
  const exact = effort ? variants.get(`${model}:${effort}`) : undefined;
  if (exact) return { model: exact, effort: null };

  const fallbackOrder: AgentEffort[] = ['medium', 'high', 'low', 'xhigh', 'max'];
  for (const level of fallbackOrder) {
    const candidate = variants.get(`${model}:${level}`);
    if (candidate) return { model: candidate, effort: null };
  }
  return { model, effort };
}

export async function loadAgyModels(): Promise<{
  models: AgentModelOption[];
  variants: Map<string, string>;
}> {
  if (agyModelsCache && agyModelsCache.expiresAt > Date.now()) {
    return { models: agyModelsCache.models, variants: agyModelsCache.variants };
  }
  try {
    const { stdout, stderr } = await execFileAsync('agy', ['models'], { timeout: 10_000 });
    const parsed = parseAgyModelsWithVariants(`${stdout}\n${stderr}`);
    if (parsed.models.length === 0) {
      return { models: [AGY_DEFAULT_MODEL], variants: new Map() };
    }
    const models = [AGY_DEFAULT_MODEL, ...parsed.models];
    agyModelsCache = {
      expiresAt: Date.now() + MODELS_CACHE_TTL_MS,
      models,
      variants: parsed.variants,
    };
    return { models, variants: parsed.variants };
  } catch {
    return { models: [AGY_DEFAULT_MODEL], variants: new Map() };
  }
}

function readCodexModels(): AgentModelOption[] {
  const home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(home, 'models_cache.json'), 'utf8')) as {
      models?: unknown;
    };
    const list = raw?.models;
    if (!Array.isArray(list)) return [CODEX_DEFAULT_MODEL];
    const models: { option: AgentModelOption; priority: number }[] = [];
    for (const entry of list) {
      if (!entry || typeof entry !== 'object') continue;
      const m = entry as Record<string, unknown>;
      if (typeof m.slug !== 'string' || !m.slug) continue;
      if (m.visibility !== undefined && m.visibility !== 'list') continue;
      const levels = Array.isArray(m.supported_reasoning_levels)
        ? m.supported_reasoning_levels
        : [];
      const efforts = levels
        .map((l) => (l && typeof l === 'object' ? (l as { effort?: unknown }).effort : l))
        .filter(isAgentEffort);
      models.push({
        option: {
          id: m.slug,
          label: typeof m.display_name === 'string' && m.display_name ? m.display_name : m.slug,
          efforts,
        },
        priority: typeof m.priority === 'number' ? m.priority : Number.MAX_SAFE_INTEGER,
      });
    }
    models.sort((a, b) => a.priority - b.priority);
    return models.length > 0 ? models.map((m) => m.option) : [CODEX_DEFAULT_MODEL];
  } catch {
    return [CODEX_DEFAULT_MODEL];
  }
}

function readClaudeSettings(
  env: NodeJS.ProcessEnv,
  homeDir: string,
): { availableModels: string[]; model?: string } {
  const configDir = env.CLAUDE_CONFIG_DIR || path.join(homeDir, '.claude');
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(configDir, 'settings.json'), 'utf8')) as {
      availableModels?: unknown;
      model?: unknown;
    };
    const ids = (value: unknown) =>
      Array.isArray(value)
        ? value
            .filter((v): v is string => typeof v === 'string' && v.trim() !== '')
            .map((v) => v.trim())
        : [];
    return {
      availableModels: ids(raw?.availableModels),
      model: typeof raw?.model === 'string' && raw.model.trim() ? raw.model.trim() : undefined,
    };
  } catch {
    return { availableModels: [] };
  }
}

export function readClaudeModels(
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = os.homedir(),
): AgentModelOption[] {
  const settings = readClaudeSettings(env, homeDir);
  const known = new Map(CLAUDE_BUILTIN_MODELS.map((m) => [m.id, m]));
  const toOption = (id: string): AgentModelOption =>
    known.get(id) ?? { id, label: id, efforts: CLAUDE_EFFORTS };

  const models: AgentModelOption[] = [];
  if (settings.availableModels.length > 0) {
    models.push(...settings.availableModels.map(toOption));
  } else {
    models.push(...CLAUDE_BUILTIN_MODELS);
    if (settings.model && settings.model !== 'default') models.push(toOption(settings.model));
  }
  const extras = (env.LOCAL_AGENT_ROUTER_CLAUDE_MODELS ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);
  models.push(...extras.map(toOption));

  const seen = new Set<string>();
  return models.filter((m) => {
    if (seen.has(m.id)) return false;
    seen.add(m.id);
    return true;
  });
}

async function getModelsForProvider(
  id: AgentProviderId,
  cliFound: boolean,
): Promise<AgentModelOption[]> {
  if (id === 'claude') return readClaudeModels();
  if (id === 'codex') return cliFound ? readCodexModels() : [CODEX_DEFAULT_MODEL];
  return cliFound ? (await loadAgyModels()).models : [AGY_DEFAULT_MODEL];
}

export async function getProvidersStatus(): Promise<RouterProviderStatus[]> {
  return Promise.all(
    PROVIDERS.map(async (p) => {
      const cliFound = await detectCli(p.cliCommand);
      const models = await getModelsForProvider(p.id, cliFound);
      return {
        ...p,
        cliFound,
        models,
      };
    }),
  );
}
