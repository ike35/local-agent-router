import { randomUUID } from 'node:crypto';
import { readJsonFile, writePrivateJson } from './json-file.ts';
import type { RouterRunJob, RouterStartRunRequest, RouterRunResponse } from '../client/protocol.ts';

export function createRunStore(
  file: string,
  execute: (request: RouterStartRunRequest, signal: AbortSignal) => Promise<RouterRunResponse>,
  migrate?: (raw: unknown) => RouterRunJob | null,
) {
  type StoredRun = RouterRunJob & { request?: RouterStartRunRequest };
  const jobs = new Map<string, StoredRun>();
  const publicJob = (job: StoredRun) => {
    const { request: _request, ...record } = job;
    return record;
  };
  const controllers = new Map<string, AbortController>();
  {
    const records = readJsonFile<unknown[]>(file, []);
    if (!Array.isArray(records)) throw new Error('Invalid run store');
    for (const raw of records) {
      const value = raw as Partial<RouterRunJob> | null;
      const job =
        typeof value?.scope === 'string' && typeof value?.workspaceDir === 'string'
          ? (value as StoredRun)
          : migrate?.(raw);
      if (!job) continue;
      if (job.status === 'running') {
        job.status = 'failed';
        job.result = {
          ok: false,
          provider: job.provider,
          exitCode: null,
          stdout: '',
          stderr: 'Agent Router restarted before this task finished.',
          durationMs: 0,
        };
      }
      jobs.set(job.id, job);
    }
  }
  const persist = () => {
    const finished = [...jobs.values()].filter((job) => job.status !== 'running');
    for (const job of finished.slice(0, Math.max(0, finished.length - 40))) jobs.delete(job.id);
    writePrivateJson(file, [...jobs.values()]);
  };
  const key = (workspaceDir: string, scope: string) => JSON.stringify([workspaceDir, scope]);
  const latest = (scope: string, workspaceDir: string) => {
    const job = [...jobs.values()]
      .reverse()
      .find((job) => key(job.workspaceDir, job.scope) === key(workspaceDir, scope));
    return job ? publicJob(job) : null;
  };
  const start = (request: RouterStartRunRequest) => {
    if (!request.workspaceDir) throw new Error('A resolved workspaceDir is required');
    const scope = request.scope ?? randomUUID();
    const running = [...jobs.values()].find(
      (job) =>
        job.status === 'running' &&
        key(job.workspaceDir, job.scope) === key(request.workspaceDir!, scope),
    );
    if (running) throw new Error('This scope already has an active agent task.');
    const controller = new AbortController();
    const job: StoredRun = {
      request: { ...request },
      instructionId: request.instructionId,
      id: randomUUID(),
      workspaceDir: request.workspaceDir,
      scope,
      ...(request.localSlide ? { localSlide: request.localSlide } : {}),
      sessionId: request.sessionId ?? '',
      displayText: request.displayText ?? request.prompt.slice(0, 200),
      provider: request.provider,
      status: 'running',
      createdAt: new Date().toISOString(),
    };
    jobs.set(job.id, job);
    controllers.set(job.id, controller);
    try {
      persist();
    } catch (error) {
      jobs.delete(job.id);
      controllers.delete(job.id);
      throw error;
    }
    void Promise.resolve()
      .then(() => execute(request, controller.signal))
      .then((result) => {
        job.result = result;
        job.status = result.ok ? 'completed' : 'failed';
      })
      .catch((error: unknown) => {
        job.status = 'failed';
        job.result = {
          ok: false,
          provider: request.provider,
          exitCode: null,
          stdout: '',
          stderr: error instanceof Error ? error.message : String(error),
          durationMs: Date.now() - Date.parse(job.createdAt),
        };
      })
      .finally(() => {
        controllers.delete(job.id);
        try {
          persist();
        } catch (error) {
          console.error('[local-agent-router] Failed to persist task result:', error);
        }
      });
    return publicJob(job);
  };
  return {
    start,
    stopAll: () => {
      for (const controller of controllers.values()) controller.abort();
    },
    latest,
    get: (id: string) => {
      const job = jobs.get(id);
      return job ? publicJob(job) : null;
    },
    stop: (id: string) => {
      const controller = controllers.get(id);
      if (!controller) return false;
      controller.abort();
      return true;
    },
  };
}
