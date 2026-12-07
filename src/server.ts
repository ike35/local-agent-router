import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  AGENT_EFFORTS,
  AGENT_PROVIDER_IDS,
  type AgentEffort,
  type AgentModelOption,
  type AgentProviderId,
  type AgentToolStep,
  type RouterHealthResponse,
  type RouterProviderStatus,
  type RouterRunRequest,
  type RouterRunResponse,
} from './protocol.ts';

const execFileAsync = promisify(execFile);

const HOST = '127.0.0.1';
const PORT = Number(process.env.OPEN_STUDIO_ROUTER_PORT) || 25280;
const TEST_UI_PORT = Number(process.env.OPEN_STUDIO_ROUTER_TEST_UI_PORT) || 25281;
const CONFIG_DIR = path.join(os.homedir(), '.open-studio');
const CONFIG_FILE = path.join(CONFIG_DIR, 'router.json');
const DEFAULT_WORKSPACE = path.join(os.homedir(), 'OpenWorkspace');

const ALLOWED_ORIGINS = [
  /^https:\/\/open-studio\.cc$/,
  /^https:\/\/[a-z0-9-]+\.open-studio\.cc$/,
  /^https:\/\/[a-z0-9-]+\.workers\.dev$/,
  /^http:\/\/localhost:\d+$/,
  /^http:\/\/127\.0\.0\.1:\d+$/,
];

type RouterLocalConfig = {
  pairingToken: string;
  workspaceDir: string;
};

function loadOrCreateConfig(): RouterLocalConfig {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) as Partial<RouterLocalConfig>;
    if (typeof raw.pairingToken === 'string' && raw.pairingToken.length >= 16) {
      try {
        fs.chmodSync(CONFIG_FILE, 0o600);
      } catch {
        // File mode changes may not be supported on every platform.
      }
      return {
        pairingToken: raw.pairingToken,
        workspaceDir: typeof raw.workspaceDir === 'string' ? raw.workspaceDir : DEFAULT_WORKSPACE,
      };
    }
  } catch {}
  const created: RouterLocalConfig = {
    pairingToken: randomBytes(18).toString('base64url'),
    workspaceDir: DEFAULT_WORKSPACE,
  };
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(created, null, 2), { mode: 0o600 });
  try {
    fs.chmodSync(CONFIG_FILE, 0o600);
  } catch {
    // File mode changes may not be supported on every platform.
  }
  return created;
}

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
const CLAUDE_MODELS: AgentModelOption[] = [
  { id: 'opus', label: 'Opus', efforts: CLAUDE_EFFORTS },
  { id: 'sonnet', label: 'Sonnet', efforts: CLAUDE_EFFORTS },
  { id: 'haiku', label: 'Haiku', efforts: [] },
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

function isAgentEffort(v: unknown): v is AgentEffort {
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

function resolveAgyModelChoice(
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

async function loadAgyModels(): Promise<{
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

async function getModelsForProvider(
  id: AgentProviderId,
  cliFound: boolean,
): Promise<AgentModelOption[]> {
  if (id === 'claude') return CLAUDE_MODELS;
  if (id === 'codex') return cliFound ? readCodexModels() : [CODEX_DEFAULT_MODEL];
  return cliFound ? (await loadAgyModels()).models : [AGY_DEFAULT_MODEL];
}

async function getProvidersStatus(): Promise<RouterProviderStatus[]> {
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

function isAllowedOrigin(origin: string | undefined): boolean {
  if (!origin) return false;
  return ALLOWED_ORIGINS.some((re) => re.test(origin));
}

function readJsonBody<T>(req: http.IncomingMessage, maxBytes = 1024 * 1024): Promise<T> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(JSON.parse(text) as T);
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

const DEFAULT_TIMEOUT_MS = Number(process.env.OPEN_STUDIO_ROUTER_TIMEOUT_MS ?? 300_000);
let nextRunId = 1;

function buildCliInvocation(
  provider: AgentProviderId,
  prompt: string,
  permissionMode: RouterRunRequest['permissionMode'] = 'auto',
  model?: string,
  effort?: AgentEffort,
  agyVariants?: Map<string, string>,
): { cmd: string; args: string[] } {
  switch (provider) {
    case 'claude': {
      const args = ['-p', prompt, '--output-format', 'text'];
      if (model) {
        args.push('--model', model);
      }
      if (effort && effort !== 'minimal') {
        args.push('--effort', effort);
      }
      if (permissionMode === 'acceptEdits') {
        args.push('--permission-mode', 'acceptEdits');
      } else if (permissionMode === 'auto') {
        args.push('--permission-mode', 'bypassPermissions');
      }
      return { cmd: 'claude', args };
    }
    case 'codex': {
      const args = ['exec', '--skip-git-repo-check'];
      if (model) {
        args.push('--model', model);
      }
      if (effort) {
        args.push('-c', `model_reasoning_effort=${effort}`);
      }
      if (permissionMode === 'acceptEdits' || permissionMode === 'auto') {
        args.push('--sandbox', 'workspace-write');
      } else {
        args.push('--sandbox', 'read-only');
      }
      args.push(prompt);
      return { cmd: 'codex', args };
    }
    case 'agy': {
      const args = ['--output-format', 'stream-json'];
      if (permissionMode === 'auto') {
        args.push('--dangerously-skip-permissions');
      } else if (permissionMode === 'acceptEdits') {
        args.push('--mode', 'accept-edits');
      } else {
        args.push('--mode', 'plan');
      }
      const resolved = resolveAgyModelChoice(
        model || null,
        effort ?? null,
        agyVariants ?? new Map(),
      );
      if (resolved.model) {
        args.push('--model', resolved.model);
      }
      if (resolved.effort) {
        args.push('--effort', resolved.effort);
      }
      args.push(`--print=${prompt}`);
      return { cmd: 'agy', args };
    }
  }
}

function parseAgyStreamOutput(
  rawStdout: string,
  cwd: string,
): { text: string; steps: AgentToolStep[]; errorText?: string } {
  const stepMap = new Map<number, AgentToolStep>();
  const orderedSteps: AgentToolStep[] = [];
  const textParts = new Map<number, string>();
  let resultResponse = '';
  let errorText: string | undefined;
  let sawJson = false;

  const extractDetail = (params?: Record<string, unknown>): string | undefined => {
    if (!params) return undefined;
    const raw =
      params.file_path ??
      params.path ??
      params.TargetFile ??
      params.AbsolutePath ??
      params.command ??
      params.CommandLine ??
      params.pattern ??
      params.Query ??
      params.query ??
      params.url;
    if (typeof raw !== 'string' || !raw.trim()) return undefined;
    const s = raw.trim();
    if (s.startsWith(cwd + path.sep)) return s.slice(cwd.length + 1);
    return s.length > 100 ? `${s.slice(0, 97)}…` : s;
  };

  for (const rawLine of rawStdout.split('\n')) {
    const line = rawLine.trim();
    if (!line || !line.startsWith('{')) continue;
    try {
      const msg = JSON.parse(line) as {
        event?: string;
        error?: string;
        step_update?: {
          step_index?: number;
          state?: string;
          step_type?: string;
          tool_name?: string;
          tool_info?: { name?: string; parameters?: Record<string, unknown> };
          text_delta?: string;
        };
        result?: { response?: string; error?: string; status?: string };
      };
      sawJson = true;
      if (msg.event === 'step_update' && msg.step_update && typeof msg.step_update.step_index === 'number') {
        const u = msg.step_update;
        const idx = u.step_index as number;
        if (u.step_type === 'tool') {
          const title = u.tool_name || u.tool_info?.name || 'tool';
          const detail = extractDetail(u.tool_info?.parameters);
          const status: 'done' | 'error' = u.state === 'ERROR' ? 'error' : 'done';
          let entry = stepMap.get(idx);
          if (!entry) {
            entry = { id: `step-${idx}`, title, detail, status };
            stepMap.set(idx, entry);
            orderedSteps.push(entry);
          } else {
            entry.title = title;
            if (detail) entry.detail = detail;
            entry.status = status;
          }
        } else if (typeof u.text_delta === 'string' && u.text_delta) {
          textParts.set(idx, (textParts.get(idx) ?? '') + u.text_delta);
        }
      } else if (msg.event === 'result' && msg.result) {
        if (typeof msg.result.response === 'string' && msg.result.response.trim()) {
          resultResponse = msg.result.response;
        }
        if (msg.result.status === 'error' || msg.result.error) {
          errorText = msg.result.error || msg.error || 'agy exited with an error';
        }
      } else if (msg.event === 'error' && msg.error) {
        errorText = msg.error;
      }
    } catch {
      // Ignore non-JSON diagnostic lines.
    }
  }

  if (!sawJson) {
    return { text: rawStdout, steps: [] };
  }

  const streamText = Array.from(textParts.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, t]) => t.trim())
    .filter(Boolean)
    .join('\n\n');

  return {
    text: (resultResponse || streamText).trim(),
    steps: orderedSteps,
    errorText,
  };
}

function runCliCommand(
  runId: number,
  cmd: string,
  args: string[],
  cwd: string,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<{ exitCode: number | null; stdout: string; stderr: string; durationMs: number }> {
  const startedAt = Date.now();
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    });
    let stdout = '';
    let stderr = '';
    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            child.kill('SIGTERM');
            const detail = (stderr || stdout).trim().slice(-400);
            console.error(
              `[open-studio/agent-router] [run#${runId}] timed out after ${timeoutMs / 1000}s`,
            );
            reject(
              new Error(
                detail
                  ? `CLI timed out after ${timeoutMs / 1000}s: ${detail}`
                  : `CLI timed out after ${timeoutMs / 1000}s`,
              ),
            );
          }, timeoutMs)
        : null;

    child.stdout.on('data', (d: Buffer) => {
      stdout += d.toString('utf8');
    });
    child.stderr.on('data', (d: Buffer) => {
      stderr += d.toString('utf8');
    });
    child.on('error', (err) => {
      if (timer) clearTimeout(timer);
      console.error(`[open-studio/agent-router] [run#${runId}] spawn error:`, err.message);
      reject(err);
    });
    child.on('close', (exitCode) => {
      if (timer) clearTimeout(timer);
      const durationMs = Date.now() - startedAt;
      console.log(
        `[open-studio/agent-router] [run#${runId}] exited code=${exitCode} duration=${durationMs}ms stdout=${stdout.length}B stderr=${stderr.length}B`,
      );
      resolve({
        exitCode,
        stdout,
        stderr,
        durationMs,
      });
    });
  });
}

function replyJson(
  res: http.ServerResponse,
  status: number,
  data: unknown,
  origin?: string,
): void {
  const payload = JSON.stringify(data);
  if (origin && isAllowedOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Router-Token');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(payload);
}

export function startRouterServer(): void {
  const config = loadOrCreateConfig();
  fs.mkdirSync(config.workspaceDir, { recursive: true });

  const server = http.createServer(async (req, res) => {
    const origin = req.headers.origin;
    if (req.method === 'OPTIONS') {
      if (!isAllowedOrigin(origin)) {
        res.writeHead(403);
        res.end();
        return;
      }
      replyJson(res, 204, {}, origin);
      return;
    }

    if (origin && !isAllowedOrigin(origin)) {
      replyJson(res, 403, { error: 'Origin not allowed' });
      return;
    }

    const token = req.headers['x-router-token'];
    if (token !== config.pairingToken) {
      replyJson(res, 401, { error: 'Invalid or missing pairing token' }, origin);
      return;
    }

    const url = new URL(req.url ?? '/', `http://${HOST}:${PORT}`);
    if (req.method === 'GET' && url.pathname === '/health') {
      const providers = await getProvidersStatus();
      const body: RouterHealthResponse = {
        ok: true,
        version: '0.1.0',
        workspaceDir: config.workspaceDir,
        providers,
      };
      replyJson(res, 200, body, origin);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/run') {
      try {
        const payload = await readJsonBody<Partial<RouterRunRequest>>(req);
        const provider = payload.provider;
        if (!provider || !AGENT_PROVIDER_IDS.includes(provider)) {
          replyJson(res, 400, { error: 'Invalid provider' }, origin);
          return;
        }
        const rawPrompt = typeof payload.prompt === 'string' ? payload.prompt.trim() : '';
        if (!rawPrompt) {
          replyJson(res, 400, { error: 'Prompt is required' }, origin);
          return;
        }
        const langInstructionMap: Record<string, string> = {
          'zh-TW': 'Traditional Chinese (繁體中文)',
          'zh-CN': 'Simplified Chinese (简体中文)',
          en: 'English',
          ja: 'Japanese (日本語)',
          es: 'Spanish (Español)',
        };
        const targetLang =
          payload.promptLanguage && payload.promptLanguage !== 'auto'
            ? langInstructionMap[payload.promptLanguage] ?? payload.promptLanguage
            : null;
        const promptLang = targetLang ? `[Please respond in ${targetLang}.]\n\n` : '';
        const runId = nextRunId++;
        const model = typeof payload.model === 'string' && payload.model ? payload.model : undefined;
        const effort = isAgentEffort(payload.effort) ? payload.effort : undefined;
        console.log(
          `[open-studio/agent-router] [run#${runId}] start provider=${provider} model=${model ?? 'default'} effort=${effort ?? 'auto'} mode=${payload.permissionMode ?? 'supervised'} cwd=${config.workspaceDir} promptChars=${rawPrompt.length}`,
        );
        const agyVariants = provider === 'agy' ? (await loadAgyModels()).variants : undefined;
        const { cmd, args } = buildCliInvocation(
          provider,
          `${promptLang}${rawPrompt}`,
          payload.permissionMode,
          model,
          effort,
          agyVariants,
        );
        const result = await runCliCommand(runId, cmd, args, config.workspaceDir);
        let stdout = result.stdout;
        let stderr = result.stderr;
        let steps: AgentToolStep[] | undefined;
        let ok = result.exitCode === 0;

        if (provider === 'agy') {
          const parsed = parseAgyStreamOutput(result.stdout, config.workspaceDir);
          stdout = parsed.text;
          steps = parsed.steps.length > 0 ? parsed.steps : undefined;
          if (parsed.errorText) {
            stderr = stderr ? `${stderr}\n${parsed.errorText}` : parsed.errorText;
            ok = false;
          }
        }

        const body: RouterRunResponse = {
          ok,
          provider,
          exitCode: result.exitCode,
          stdout,
          stderr,
          durationMs: result.durationMs,
          steps,
        };
        replyJson(res, 200, body, origin);
      } catch (err) {
        replyJson(
          res,
          500,
          { error: err instanceof Error ? err.message : 'Failed to run agent CLI' },
          origin,
        );
      }
      return;
    }

    replyJson(res, 404, { error: 'Not found' }, origin);
  });

  server.listen(PORT, HOST, () => {
    console.log(`[open-studio/agent-router] listening on http://${HOST}:${PORT}`);
    console.log(`[open-studio/agent-router] workspace: ${config.workspaceDir}`);
    console.log(`[open-studio/agent-router] pairing token: ${config.pairingToken}`);
  });

  const testUiServer = http.createServer((req, res) => {
    if (req.method !== 'GET' || (req.url !== '/' && req.url !== '/index.html')) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    try {
      const html = fs.readFileSync(new URL('../web/test-ui.html', import.meta.url));
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      });
      res.end(html);
    } catch (error) {
      console.error('[open-studio/agent-router] failed to load test UI:', error);
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Test UI could not be loaded.');
    }
  });
  testUiServer.listen(TEST_UI_PORT, HOST, () => {
    console.log(`[open-studio/agent-router] test UI: http://${HOST}:${TEST_UI_PORT}`);
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  startRouterServer();
}
