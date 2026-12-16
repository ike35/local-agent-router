import path from 'node:path';
import type { AgentToolStep, RouterTokenUsage } from '../client/protocol.ts';

export function parseAgyStreamOutput(rawStdout: string, cwd: string): ParsedRun {
  const stepMap = new Map<number, AgentToolStep>();
  const orderedSteps: AgentToolStep[] = [];
  const textParts = new Map<number, string>();
  let resultResponse = '';
  let errorText: string | undefined;
  let usage: RouterTokenUsage | undefined;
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
        result?: {
          response?: string;
          error?: string;
          status?: string;
          usage?: {
            input_tokens?: unknown;
            output_tokens?: unknown;
            cache_read_tokens?: unknown;
            thinking_tokens?: unknown;
          };
        };
      };
      sawJson = true;
      if (
        msg.event === 'step_update' &&
        msg.step_update &&
        typeof msg.step_update.step_index === 'number'
      ) {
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
        const reported = msg.result.usage;
        const uncachedInputTokens = optionalTokenCount(reported?.input_tokens);
        const outputTokens = optionalTokenCount(reported?.output_tokens);
        const cachedInputTokens = optionalTokenCount(reported?.cache_read_tokens);
        const reasoningTokens = optionalTokenCount(reported?.thinking_tokens);
        // The final usage is cumulative, and agy reports uncached and cached input separately.
        if (uncachedInputTokens !== undefined && outputTokens !== undefined) {
          usage = {
            inputTokens: uncachedInputTokens + (cachedInputTokens ?? 0),
            outputTokens,
            ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
            ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
          };
        }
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
    ...(usage ? { usage } : {}),
  };
}

type ParsedRun = {
  text: string;
  steps: AgentToolStep[];
  errorText?: string;
  usage?: RouterTokenUsage;
  finishReason?: string;
};

function optionalTokenCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : undefined;
}

function tokenCount(value: unknown): number {
  return optionalTokenCount(value) ?? 0;
}

// A partial count across several turns would understate the run's usage.
function sumTokenCount(previous: number | undefined, next: unknown): number | undefined {
  const count = optionalTokenCount(next);
  return previous !== undefined && count !== undefined ? previous + count : undefined;
}

function stepDetail(raw: unknown, cwd: string): string | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  const s = raw.trim();
  if (s.startsWith(cwd + path.sep)) return s.slice(cwd.length + 1);
  return s.length > 100 ? `${s.slice(0, 97)}…` : s;
}

function parseJsonLines(rawStdout: string): Record<string, any>[] {
  const events: Record<string, any>[] = [];
  for (const rawLine of rawStdout.split('\n')) {
    const line = rawLine.trim();
    if (!line.startsWith('{')) continue;
    try {
      events.push(JSON.parse(line));
    } catch {
      // Ignore non-JSON diagnostic lines.
    }
  }
  return events;
}

/** Parses `claude --output-format stream-json --verbose` into the final text plus tool steps. */
export function parseClaudeStreamOutput(rawStdout: string, cwd: string): ParsedRun {
  const events = parseJsonLines(rawStdout).filter((e) => typeof e.type === 'string');
  if (!events.some((e) => e.type === 'assistant' || e.type === 'result')) {
    return { text: rawStdout, steps: [] };
  }
  const steps: AgentToolStep[] = [];
  const byToolId = new Map<string, AgentToolStep>();
  let lastText = '';
  let resultText = '';
  let errorText: string | undefined;
  let usage: RouterTokenUsage | undefined;
  let finishReason: string | undefined;
  for (const e of events) {
    const blocks: Record<string, any>[] = (
      Array.isArray(e.message?.content) ? e.message.content : []
    ).filter((b: unknown) => b !== null && typeof b === 'object');
    if (e.type === 'assistant') {
      for (const b of blocks) {
        if (b.type === 'tool_use') {
          const input = (b.input ?? {}) as Record<string, unknown>;
          const step: AgentToolStep = {
            id: String(b.id),
            title: String(b.name ?? 'tool'),
            detail: stepDetail(
              input.file_path ??
                input.path ??
                input.command ??
                input.pattern ??
                input.query ??
                input.url ??
                input.description,
              cwd,
            ),
            status: 'done',
          };
          byToolId.set(step.id, step);
          steps.push(step);
        } else if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
          lastText = b.text;
        }
      }
    } else if (e.type === 'user') {
      for (const b of blocks) {
        if (b.type === 'tool_result' && b.is_error) {
          const step = byToolId.get(String(b.tool_use_id));
          if (step) step.status = 'error';
        }
      }
    } else if (e.type === 'result') {
      if (typeof e.stop_reason === 'string') finishReason = e.stop_reason;
      if (typeof e.result === 'string') resultText = e.result;
      if (e.is_error) errorText = resultText || 'claude exited with an error';
      // Cached prompt tokens are still input the model read, so they count toward the total.
      const u = e.usage;
      if (u && typeof u === 'object') {
        const cachedInputTokens = optionalTokenCount(u.cache_read_input_tokens);
        const cacheWriteInputTokens = optionalTokenCount(u.cache_creation_input_tokens);
        const reasoningTokens = optionalTokenCount(u.output_tokens_details?.thinking_tokens);
        usage = {
          inputTokens:
            tokenCount(u.input_tokens) + (cacheWriteInputTokens ?? 0) + (cachedInputTokens ?? 0),
          outputTokens: tokenCount(u.output_tokens),
          ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
          ...(cacheWriteInputTokens !== undefined ? { cacheWriteInputTokens } : {}),
          ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
        };
      }
    }
  }
  return {
    text: (resultText || lastText).trim(),
    steps,
    errorText,
    ...(usage ? { usage } : {}),
    ...(finishReason ? { finishReason } : {}),
  };
}

/** Parses `codex exec --json` into the final agent message plus command and file-change steps. */
export function parseCodexJsonOutput(rawStdout: string, cwd: string): ParsedRun {
  const events = parseJsonLines(rawStdout).filter((e) => typeof e.type === 'string');
  if (!events.some((e) => e.type.startsWith('item.') || e.type.startsWith('turn.'))) {
    return { text: rawStdout, steps: [] };
  }
  const steps: AgentToolStep[] = [];
  let lastText = '';
  let errorText: string | undefined;
  let usage: RouterTokenUsage | undefined;
  for (const e of events) {
    const item = e.item as Record<string, any> | undefined;
    if (e.type === 'item.completed' && item && typeof item === 'object') {
      if (item.type === 'agent_message' && typeof item.text === 'string' && item.text.trim()) {
        lastText = item.text;
      } else if (item.type === 'command_execution') {
        const command = String(item.command ?? '').replace(
          /^\S*\/(?:ba|z)?sh -lc\s+(['"])([\s\S]*)\1$/,
          '$2',
        );
        const failed = typeof item.exit_code === 'number' && item.exit_code !== 0;
        steps.push({
          id: String(item.id),
          title: 'Run command',
          detail: stepDetail(command, cwd),
          status: failed ? 'error' : 'done',
        });
      } else if (item.type === 'file_change') {
        for (const [i, change] of (Array.isArray(item.changes) ? item.changes : []).entries()) {
          steps.push({
            id: `${item.id}-${i}`,
            title: 'Edit',
            detail: stepDetail(change?.path, cwd),
            status: item.status === 'failed' ? 'error' : 'done',
          });
        }
      }
    } else if (e.type === 'turn.completed' && e.usage && typeof e.usage === 'object') {
      // One run can take several turns; Codex reports each turn separately, so they are added up.
      const cachedInputTokens = sumTokenCount(
        usage ? usage.cachedInputTokens : 0,
        e.usage.cached_input_tokens,
      );
      const cacheWriteInputTokens = sumTokenCount(
        usage ? usage.cacheWriteInputTokens : 0,
        e.usage.cache_write_input_tokens,
      );
      const reasoningTokens = sumTokenCount(
        usage ? usage.reasoningTokens : 0,
        e.usage.reasoning_output_tokens,
      );
      usage = {
        inputTokens: (usage?.inputTokens ?? 0) + tokenCount(e.usage.input_tokens),
        outputTokens: (usage?.outputTokens ?? 0) + tokenCount(e.usage.output_tokens),
        ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
        ...(cacheWriteInputTokens !== undefined ? { cacheWriteInputTokens } : {}),
        ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
      };
    } else if (e.type === 'turn.failed' || e.type === 'error') {
      errorText = String(e.error?.message ?? e.message ?? 'codex exited with an error');
    }
  }
  return { text: lastText.trim(), steps, errorText, ...(usage ? { usage } : {}) };
}
