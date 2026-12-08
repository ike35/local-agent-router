import fs from 'node:fs';
import path from 'node:path';
import type { RouterRunRequest } from '../client/protocol.ts';

export function resolveLocalSlide(value: RouterRunRequest['localSlide']) {
  if (
    !value ||
    typeof value.projectDir !== 'string' ||
    !path.isAbsolute(value.projectDir) ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value.id)
  )
    throw new Error('Invalid local slide target');
  const projectDir = fs.realpathSync(value.projectDir);
  const manifest = JSON.parse(fs.readFileSync(path.join(projectDir, 'package.json'), 'utf8')) as {
    name?: string;
  };
  if (manifest.name !== '@open-studio/web')
    throw new Error('The slide target must be an Open Studio web project');
  const root = fs.realpathSync(path.join(projectDir, 'local-slides'));
  const file = fs.realpathSync(path.join(root, value.id, 'index.tsx'));
  const relative = path.relative(root, file);
  if (relative.startsWith('..') || path.isAbsolute(relative))
    throw new Error('Slide target is outside the slides directory');
  return { localSlide: { projectDir, id: value.id }, file };
}

/** Compatibility for clients using the pre-generic Slide API. */
export function adaptLegacySlideRequest(request: import('../protocol.ts').RouterRunRequest) {
  if (!request.localSlide) return request;
  const target = resolveLocalSlide(request.localSlide);
  return {
    ...request,
    workspaceDir: target.localSlide.projectDir,
    targetFiles: [`local-slides/${target.localSlide.id}/index.tsx`],
    scope: `slide/${target.localSlide.id}`,
    permissionMode: request.permissionMode ?? ('auto' as const),
    timeoutMs: request.timeoutMs ?? 0,
  };
}

export function migrateLegacyRun(raw: unknown): import('../protocol.ts').RouterRunJob | null {
  if (!raw || typeof raw !== 'object') return null;
  const job = raw as import('../protocol.ts').RouterRunJob;
  if (
    !job.localSlide ||
    typeof job.localSlide.projectDir !== 'string' ||
    typeof job.localSlide.id !== 'string'
  )
    return null;
  return { ...job, workspaceDir: job.localSlide.projectDir, scope: `slide/${job.localSlide.id}` };
}

export const LEGACY_ALLOWED_ORIGINS = [
  'https://open-studio.cc',
  'https://*.open-studio.cc',
  'https://*.workers.dev',
];

export function legacyRunQuery(
  query: URLSearchParams,
): { workspaceDir: string; scope: string } | null {
  if (!query.has('projectDir') || !query.has('id')) return null;
  const target = resolveLocalSlide({ projectDir: query.get('projectDir')!, id: query.get('id')! });
  return { workspaceDir: target.localSlide.projectDir, scope: `slide/${target.localSlide.id}` };
}
