import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  RouterRunDiagnostics,
  RouterRunRequest,
  RouterRunResponse,
  AgentToolStep,
  RouterTokenUsage,
} from '../client/protocol.ts';
import type { RouterLocalConfig } from '../config/config.ts';
import { runtimeOptions } from '../config/runtime.ts';
import { isAgentEffort, loadAgyModels } from '../providers/catalog.ts';
import { buildCliInvocation, getProviderStatelessCapability } from '../providers/invocation.ts';
import {
  parseAgyStreamOutput,
  parseClaudeStreamOutput,
  parseCodexJsonOutput,
} from '../providers/output.ts';
import { resolveWorkspace, snapshotFiles } from './workspace.ts';
import { runCliCommand } from './process.ts';

let nextRunId = 1;

export function createExecutor(config: RouterLocalConfig, runCommand = runCliCommand) {
  const DEFAULT_TIMEOUT_MS = runtimeOptions().timeoutMs;
  return async (
    payload: RouterRunRequest,
    signal?: AbortSignal,
    onActivity?: (stream: 'stdout' | 'stderr') => void,
  ): Promise<RouterRunResponse> => {
    const provider = payload.provider;
    const rawPrompt = typeof payload.prompt === 'string' ? payload.prompt.trim() : '';
    if (!rawPrompt) {
      throw new Error('Prompt is required');
    }
    const rawSystemPrompt =
      typeof payload.systemPrompt === 'string' ? payload.systemPrompt.trim() : '';
    const feature =
      typeof payload.feature === 'string' && payload.feature.trim()
        ? payload.feature.trim()
        : undefined;
    const stateless = payload.stateless === true;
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
    const isolatedDir = stateless
      ? fs.mkdtempSync(path.join(os.tmpdir(), 'lar-stateless-'))
      : undefined;
    const workspace = stateless ? undefined : resolveWorkspace(payload, config.workspaceDir);
    const cwd = isolatedDir ?? workspace!.workspaceDir;
    const before = workspace ? await snapshotFiles(workspace.files) : undefined;
    const model = typeof payload.model === 'string' && payload.model ? payload.model : undefined;
    const effort = isAgentEffort(payload.effort) ? payload.effort : undefined;
    console.log(
      `[local-agent-router] [run#${runId}] start provider=${provider} model=${model ?? 'default'} effort=${effort ?? 'auto'} mode=${payload.permissionMode ?? 'auto'} feature=${feature ?? 'none'} stateless=${stateless} cwd=${cwd} systemChars=${rawSystemPrompt.length} promptChars=${rawPrompt.length}`,
    );
    const agyVariants = provider === 'agy' ? (await loadAgyModels()).variants : undefined;
    const rawAttachments = Array.isArray(payload.attachments) ? payload.attachments : [];
    const attachmentsRoot = path.join(cwd, '.open-studio-attachments');
    const runAttachmentsDir = path.join(attachmentsRoot, `run-${runId}`);
    const savedAttachments: Array<{ name: string; mimeType: string; filePath: string }> = [];

    if (!stateless && rawAttachments.length > 0) {
      fs.mkdirSync(runAttachmentsDir, { recursive: true });
      for (let i = 0; i < rawAttachments.length; i += 1) {
        const att = rawAttachments[i];
        if (!att || typeof att.dataBase64 !== 'string' || !att.dataBase64) continue;
        const rawName = typeof att.name === 'string' && att.name ? att.name : `attachment-${i + 1}`;
        const safeName =
          path.basename(rawName).replace(/[^a-zA-Z0-9._-]/g, '_') || `attachment-${i + 1}`;
        const filePath = path.join(runAttachmentsDir, `${i + 1}-${safeName}`);
        fs.writeFileSync(filePath, Buffer.from(att.dataBase64, 'base64'));
        savedAttachments.push({
          name: rawName,
          mimeType:
            typeof att.mimeType === 'string' && att.mimeType
              ? att.mimeType
              : 'application/octet-stream',
          filePath,
        });
      }
    }

    const attachmentNote =
      savedAttachments.length > 0
        ? `\n\n[Attached binary files saved locally for inspection. Use your file-reading or multimodal tool to inspect them:\n${savedAttachments
            .map(
              (a) => `<attached_file name="${a.name}" type="${a.mimeType}" path="${a.filePath}" />`,
            )
            .join('\n')}\n]`
        : '';

    let result: Awaited<ReturnType<typeof runCommand>>;
    try {
      const { cmd, args } = buildCliInvocation(
        provider,
        `${promptLang}${rawPrompt}${attachmentNote}`,
        payload.permissionMode,
        model,
        effort,
        agyVariants,
        {
          systemPrompt: rawSystemPrompt || undefined,
          stateless,
        },
      );
      result = await runCommand(
        runId,
        cmd,
        args,
        cwd,
        payload.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        signal,
        onActivity,
      );
    } finally {
      if (savedAttachments.length > 0) {
        fs.rmSync(runAttachmentsDir, { recursive: true, force: true });
        try {
          if (fs.existsSync(attachmentsRoot) && fs.readdirSync(attachmentsRoot).length === 0) {
            fs.rmdirSync(attachmentsRoot);
          }
        } catch {
          // ignore cleanup errors
        }
      }
      if (isolatedDir) {
        try {
          fs.rmSync(isolatedDir, { recursive: true, force: true });
        } catch {
          // ignore cleanup errors
        }
      }
    }
    let stdout = result.stdout;
    let stderr = result.stderr;
    let steps: AgentToolStep[] | undefined;
    let usage: RouterTokenUsage | undefined;
    let finishReason: string | undefined;
    let ok = result.exitCode === 0;

    const parse =
      provider === 'agy'
        ? parseAgyStreamOutput
        : provider === 'claude'
          ? parseClaudeStreamOutput
          : provider === 'codex'
            ? parseCodexJsonOutput
            : undefined;
    if (parse) {
      try {
        const parsed = parse(result.stdout, cwd);
        stdout = parsed.text;
        steps = parsed.steps.length > 0 ? parsed.steps : undefined;
        usage = parsed.usage;
        finishReason = parsed.finishReason;
        if (parsed.errorText) {
          stderr = stderr ? `${stderr}\n${parsed.errorText}` : parsed.errorText;
          ok = false;
        }
      } catch (error) {
        // Output parsing only adds steps; a parser failure must never fail the run itself.
        console.error(`[local-agent-router] could not parse ${provider} output: ${String(error)}`);
      }
    }

    const after = workspace ? await snapshotFiles(workspace.files) : undefined;
    const changedFiles =
      workspace && before && after
        ? [...workspace.files.keys()].filter((name) => {
            const previous = before.get(name);
            const current = after.get(name);
            return previous === null
              ? current !== null
              : current === null || !previous!.equals(current!);
          })
        : [];
    const capability = getProviderStatelessCapability(provider);
    const diagnostics: RouterRunDiagnostics = {
      provider,
      ...(model ? { model } : {}),
      ...(feature ? { feature } : {}),
      statelessRequested: stateless,
      statelessSupported: stateless ? capability.supported : false,
      statelessSupport: capability.support,
      systemPromptChars: rawSystemPrompt.length,
      userPromptChars: rawPrompt.length,
      durationMs: result.durationMs,
      ...(usage ? { usage } : {}),
      ...(stateless && capability.limitation ? { limitation: capability.limitation } : {}),
    };
    console.log(
      `[local-agent-router] [run#${runId}] done provider=${provider} model=${model ?? 'default'} feature=${feature ?? 'none'} statelessRequested=${stateless} statelessSupported=${diagnostics.statelessSupported} systemChars=${rawSystemPrompt.length} userChars=${rawPrompt.length} inputTokens=${usage?.inputTokens ?? 'na'} cachedInputTokens=${usage?.cachedInputTokens ?? 'na'} reasoningTokens=${usage?.reasoningTokens ?? 'na'} outputTokens=${usage?.outputTokens ?? 'na'} durationMs=${result.durationMs} ok=${ok}`,
    );
    const body: RouterRunResponse = {
      ok,
      provider,
      exitCode: result.exitCode,
      stdout,
      stderr,
      durationMs: result.durationMs,
      steps,
      usage,
      finishReason,
      changedFiles: !stateless && payload.targetFiles !== undefined ? changedFiles : undefined,
      documentChanged:
        !stateless && payload.targetFiles !== undefined ? changedFiles.length > 0 : undefined,
      diagnostics,
    };
    return body;
  };
}
