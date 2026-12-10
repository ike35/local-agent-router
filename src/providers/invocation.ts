import type { AgentProviderId, AgentEffort, RouterRunRequest } from '../client/protocol.ts';
import { resolveAgyModelChoice } from './catalog.ts';

export function buildCliInvocation(
  provider: AgentProviderId,
  prompt: string,
  permissionMode: RouterRunRequest['permissionMode'] = 'auto',
  model?: string,
  effort?: AgentEffort,
  agyVariants?: Map<string, string>,
): { cmd: string; args: string[] } {
  switch (provider) {
    case 'claude': {
      const args = ['-p', prompt, '--output-format', 'stream-json', '--verbose'];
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
      const args = ['exec', '--json', '--skip-git-repo-check'];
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
