import path from 'node:path';
import type { AgentToolStep } from '../client/protocol.ts';

export function parseAgyStreamOutput(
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
