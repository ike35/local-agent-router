import type { RouterRunRequest, RouterRunResponse, AgentToolStep } from '../client/protocol.ts';
import type { RouterLocalConfig } from '../config/config.ts';
import { runtimeOptions } from '../config/runtime.ts';
import { isAgentEffort, loadAgyModels } from '../providers/catalog.ts';
import { buildCliInvocation } from '../providers/invocation.ts';
import { parseAgyStreamOutput } from '../providers/output.ts';
import { resolveWorkspace, snapshotFiles } from './workspace.ts';
import { runCliCommand } from './process.ts';

let nextRunId = 1;

export function createExecutor(config: RouterLocalConfig, runCommand = runCliCommand) {
  const DEFAULT_TIMEOUT_MS = runtimeOptions().timeoutMs;
  return async (payload: RouterRunRequest, signal?: AbortSignal): Promise<RouterRunResponse> => {
    const provider = payload.provider;
    const rawPrompt = typeof payload.prompt === 'string' ? payload.prompt.trim() : '';
    if (!rawPrompt) {
      throw new Error('Prompt is required');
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
        ? (langInstructionMap[payload.promptLanguage] ?? payload.promptLanguage)
        : null;
    const promptLang = targetLang ? `[Please respond in ${targetLang}.]\n\n` : '';
    const runId = nextRunId++;
    const workspace = resolveWorkspace(payload, config.workspaceDir);
    const cwd = workspace.workspaceDir;
    const before = await snapshotFiles(workspace.files);
    const model = typeof payload.model === 'string' && payload.model ? payload.model : undefined;
    const effort = isAgentEffort(payload.effort) ? payload.effort : undefined;
    console.log(
      `[local-agent-router] [run#${runId}] start provider=${provider} model=${model ?? 'default'} effort=${effort ?? 'auto'} mode=${payload.permissionMode ?? 'auto'} cwd=${cwd} promptChars=${rawPrompt.length}`,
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
    const result = await runCommand(
      runId,
      cmd,
      args,
      cwd,
      payload.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      signal,
    );
    let stdout = result.stdout;
    let stderr = result.stderr;
    let steps: AgentToolStep[] | undefined;
    let ok = result.exitCode === 0;

    if (provider === 'agy') {
      const parsed = parseAgyStreamOutput(result.stdout, cwd);
      stdout = parsed.text;
      steps = parsed.steps.length > 0 ? parsed.steps : undefined;
      if (parsed.errorText) {
        stderr = stderr ? `${stderr}\n${parsed.errorText}` : parsed.errorText;
        ok = false;
      }
    }

    const after = await snapshotFiles(workspace.files);
    const changedFiles = [...workspace.files.keys()].filter((name) => {
      const previous = before.get(name);
      const current = after.get(name);
      return previous === null ? current !== null : current === null || !previous!.equals(current!);
    });
    const body: RouterRunResponse = {
      ok,
      provider,
      exitCode: result.exitCode,
      stdout,
      stderr,
      durationMs: result.durationMs,
      steps,
      changedFiles: payload.targetFiles === undefined ? undefined : changedFiles,
      documentChanged: payload.targetFiles === undefined ? undefined : changedFiles.length > 0,
    };
    return body;
  };
}
