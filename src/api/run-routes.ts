import type http from 'node:http';
import {
  AGENT_PROVIDER_IDS,
  type RouterRunRequest,
  type RouterRunResponse,
  type RouterStartRunRequest,
} from '../client/protocol.ts';
import type { RouterLocalConfig } from '../config/config.ts';
import { legacyRunQuery } from '../compat/open-studio.ts';
import type { createRunStore } from '../storage/run-store.ts';
import { resolveWorkspace } from '../runtime/workspace.ts';
import { readJsonBody, replyJson } from './http.ts';

type RunRoutesOptions = {
  config: RouterLocalConfig;
  runs: ReturnType<typeof createRunStore>;
  prepare: (request: RouterRunRequest) => RouterRunRequest;
  executePrompt: (
    request: RouterRunRequest,
    signal?: AbortSignal,
    onActivity?: (stream: 'stdout' | 'stderr') => void,
  ) => Promise<RouterRunResponse>;
};

export function createRunRoutes({ config, runs, prepare, executePrompt }: RunRoutesOptions) {
  return async (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL,
    origin?: string,
  ): Promise<boolean> => {
    if (url.pathname === '/runs' || url.pathname.startsWith('/runs/')) {
      try {
        if (req.method === 'POST' && url.pathname === '/runs') {
          const payload = await readJsonBody<RouterStartRunRequest>(req);
          if (!payload || typeof payload !== 'object') throw new Error('Invalid task request');
          if (
            payload.scope !== undefined &&
            (typeof payload.scope !== 'string' ||
              !payload.scope.trim() ||
              payload.scope.length > 512)
          )
            throw new Error('scope must be a nonempty string of at most 512 characters');
          if (payload.sessionId !== undefined && typeof payload.sessionId !== 'string')
            throw new Error('Invalid sessionId');
          if (payload.displayText !== undefined && typeof payload.displayText !== 'string')
            throw new Error('Invalid displayText');
          const job = runs.start({ ...payload, ...prepare(payload) });
          replyJson(res, 202, job, origin);
          return true;
        }
        if (req.method === 'GET' && url.pathname === '/runs') {
          const legacy = legacyRunQuery(url.searchParams);
          const workspaceDir = resolveWorkspace(
            {
              workspaceDir:
                legacy?.workspaceDir ?? url.searchParams.get('workspaceDir') ?? undefined,
            },
            config.workspaceDir,
          ).workspaceDir;
          const scope = legacy?.scope ?? url.searchParams.get('scope');
          if (!scope) throw new Error('scope is required');
          replyJson(res, 200, runs.latest(scope, workspaceDir), origin);
          return true;
        }
        const match = /^\/runs\/([a-f0-9-]+)(\/stop)?$/.exec(url.pathname);
        if (match && req.method === 'GET' && !match[2]) {
          const job = runs.get(match[1]);
          replyJson(res, job ? 200 : 404, job ?? { error: 'Task not found' }, origin);
          return true;
        }
        if (match && req.method === 'POST' && match[2]) {
          replyJson(res, 200, { ok: runs.stop(match[1]) }, origin);
          return true;
        }
        replyJson(res, 404, { error: 'Not found' }, origin);
      } catch (error) {
        replyJson(
          res,
          400,
          { error: error instanceof Error ? error.message : String(error) },
          origin,
        );
      }
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/run') {
      const streaming = req.headers.accept?.includes('application/x-ndjson') ?? false;
      const sendEvent = (event: unknown) => {
        if (streaming && !res.destroyed) res.write(`${JSON.stringify(event)}\n`);
      };
      try {
        const payload = await readJsonBody<Partial<RouterRunRequest>>(req);
        if (!payload || typeof payload !== 'object') {
          replyJson(res, 400, { error: 'Invalid request' }, origin);
          return true;
        }
        const provider = payload.provider;
        if (!provider || !AGENT_PROVIDER_IDS.includes(provider)) {
          replyJson(res, 400, { error: 'Invalid provider' }, origin);
          return true;
        }
        if (typeof payload.prompt !== 'string' || !payload.prompt.trim()) {
          replyJson(res, 400, { error: 'Prompt is required' }, origin);
          return true;
        }
        let prepared: RouterRunRequest;
        try {
          prepared = prepare(payload as RouterRunRequest);
        } catch (error) {
          replyJson(
            res,
            400,
            { error: error instanceof Error ? error.message : String(error) },
            origin,
          );
          return true;
        }
        if (streaming) {
          if (origin) {
            res.setHeader('Access-Control-Allow-Origin', origin);
            res.setHeader('Vary', 'Origin');
          }
          res.writeHead(200, {
            'Content-Type': 'application/x-ndjson; charset=utf-8',
            'Cache-Control': 'no-store',
          });
          sendEvent({ type: 'started', at: Date.now() });
        }
        let lastActivity = 0;
        const body = await executePrompt(prepared, undefined, (stream) => {
          if (Date.now() - lastActivity < 1000) return;
          lastActivity = Date.now();
          sendEvent({ type: 'activity', stream, at: lastActivity });
        });
        if (streaming) {
          sendEvent({ type: 'result', result: body });
          res.end();
        } else replyJson(res, 200, body, origin);
      } catch (err) {
        const error = err instanceof Error ? err.message : 'Failed to run agent CLI';
        if (res.headersSent) {
          sendEvent({ type: 'error', error });
          res.end();
        } else replyJson(res, 500, { error }, origin);
      }
      return true;
    }

    return false;
  };
}
