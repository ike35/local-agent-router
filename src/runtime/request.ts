import { AGENT_PROVIDER_IDS, type RouterRunRequest } from '../client/protocol.ts';
import type { RouterLocalConfig } from '../config/config.ts';
import { adaptLegacySlideRequest } from '../compat/open-studio.ts';
import { resolveWorkspace } from './workspace.ts';

export function prepareRequest(
  input: RouterRunRequest,
  config: RouterLocalConfig,
): RouterRunRequest {
  if (!input || !AGENT_PROVIDER_IDS.includes(input.provider)) throw new Error('Invalid provider');
  if (typeof input.prompt !== 'string' || !input.prompt.trim())
    throw new Error('Prompt is required');
  const request = adaptLegacySlideRequest(input);
  if (request.systemPrompt !== undefined && typeof request.systemPrompt !== 'string')
    throw new Error('Invalid systemPrompt');
  if (
    request.feature !== undefined &&
    (typeof request.feature !== 'string' || !request.feature.trim() || request.feature.length > 128)
  )
    throw new Error('Invalid feature');
  if (request.stateless !== undefined && typeof request.stateless !== 'boolean')
    throw new Error('Invalid stateless flag');
  if (request.stateless && request.targetFiles !== undefined)
    throw new Error('targetFiles is not supported in stateless mode');
  if (
    request.instructionId !== undefined &&
    (typeof request.instructionId !== 'string' ||
      !request.instructionId.trim() ||
      request.instructionId.length > 512)
  )
    throw new Error('Invalid instructionId');
  if (
    request.timeoutMs !== undefined &&
    (!Number.isInteger(request.timeoutMs) ||
      request.timeoutMs < 0 ||
      request.timeoutMs > 2_147_483_647)
  )
    throw new Error('timeoutMs must be a nonnegative integer');
  if (
    request.permissionMode !== undefined &&
    !['supervised', 'acceptEdits', 'auto'].includes(request.permissionMode)
  )
    throw new Error('Invalid permissionMode');
  const workspace = resolveWorkspace(request, config.workspaceDir);
  return { ...request, workspaceDir: workspace.workspaceDir };
}
