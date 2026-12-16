import type {
  AgentProviderId,
  AgentEffort,
  RouterRunRequest,
  RouterStatelessSupport,
} from '../client/protocol.ts';
import { resolveAgyModelChoice } from './catalog.ts';

export type ProviderStatelessCapability = {
  supported: boolean;
  support: RouterStatelessSupport;
  limitation?: string;
};

export function getProviderStatelessCapability(
  provider: AgentProviderId,
): ProviderStatelessCapability {
  switch (provider) {
    case 'claude':
      return { supported: true, support: 'full' };
    case 'codex':
      return {
        supported: false,
        support: 'partial',
        limitation:
          'Codex CLI isolates workspace, user config, rules, MCP startup, and session persistence (--ephemeral, --ignore-user-config, --ignore-rules, --sandbox read-only), but still loads its built-in agent instructions and core tool schemas (~11k input tokens).',
      };
    case 'agy':
      return {
        supported: false,
        support: 'partial',
        limitation:
          'Antigravity CLI isolates workspace context and slash commands (--new-project, --disable-slash-commands, --mode plan), but does not support replacing its built-in system prompt, disabling built-in tools, or disabling session persistence (~10k input tokens).',
      };
  }
}

const CODEX_STATELESS_DISABLED_FEATURES = [
  'shell_tool',
  'unified_exec',
  'view_image',
  'apps',
  'browser_use',
  'computer_use',
  'image_generation',
  'hooks',
  'sleep_tool',
  'goals',
] as const;

export type CliInvocationOptions = {
  systemPrompt?: string;
  stateless?: boolean;
};

export function buildCliInvocation(
  provider: AgentProviderId,
  prompt: string,
  permissionMode: RouterRunRequest['permissionMode'] = 'auto',
  model?: string,
  effort?: AgentEffort,
  agyVariants?: Map<string, string>,
  options?: CliInvocationOptions,
): { cmd: string; args: string[] } {
  const stateless = options?.stateless === true;
  const systemPrompt = options?.systemPrompt?.trim() ? options.systemPrompt.trim() : undefined;

  switch (provider) {
    case 'claude': {
      const args = ['-p', prompt, '--output-format', 'stream-json', '--verbose'];
      if (model) {
        args.push('--model', model);
      }
      if (effort && effort !== 'minimal') {
        args.push('--effort', effort);
      }
      if (stateless) {
        args.push(
          '--safe-mode',
          '--tools',
          '',
          '--no-session-persistence',
          '--strict-mcp-config',
          '--disable-slash-commands',
          '--system-prompt',
          systemPrompt ?? '',
          '--permission-mode',
          'dontAsk',
        );
      } else {
        if (systemPrompt) {
          args.push('--append-system-prompt', systemPrompt);
        }
        if (permissionMode === 'acceptEdits') {
          args.push('--permission-mode', 'acceptEdits');
        } else if (permissionMode === 'auto') {
          args.push('--permission-mode', 'bypassPermissions');
        }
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
      if (stateless) {
        args.push(
          '--ephemeral',
          '--ignore-user-config',
          '--ignore-rules',
          '--sandbox',
          'read-only',
        );
        for (const feature of CODEX_STATELESS_DISABLED_FEATURES) {
          args.push('--disable', feature);
        }
        if (systemPrompt) {
          args.push('-c', `developer_instructions=${JSON.stringify(systemPrompt)}`);
        }
        args.push(prompt);
      } else {
        if (permissionMode === 'acceptEdits' || permissionMode === 'auto') {
          args.push('--sandbox', 'workspace-write');
        } else {
          args.push('--sandbox', 'read-only');
        }
        args.push(systemPrompt ? `${systemPrompt}\n\n${prompt}` : prompt);
      }
      return { cmd: 'codex', args };
    }
    case 'agy': {
      const args = ['--output-format', 'stream-json'];
      if (stateless) {
        args.push('--mode', 'plan', '--disable-slash-commands', '--new-project');
      } else if (permissionMode === 'auto') {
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
      const effectivePrompt = systemPrompt ? `${systemPrompt}\n\n${prompt}` : prompt;
      args.push(`--print=${effectivePrompt}`);
      return { cmd: 'agy', args };
    }
  }
}
