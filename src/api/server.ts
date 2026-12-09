import http from 'node:http';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createInstructionStore } from '../storage/instruction-store.ts';
import { handleInstructionRoute } from './instruction-routes.ts';
import { createRunRoutes } from './run-routes.ts';
import { type RouterRunRequest, type RouterHealthResponse } from '../client/protocol.ts';
import type { RouterLocalConfig } from '../config/config.ts';
import { originAllowed } from '../config/origins.ts';
import { migrateLegacyRun } from '../compat/open-studio.ts';
import { createRunStore } from '../storage/run-store.ts';
import { createExecutor } from '../runtime/executor.ts';
import { runCliCommand } from '../runtime/process.ts';
import { prepareRequest } from '../runtime/request.ts';
import { getProvidersStatus } from '../providers/catalog.ts';
import { replyJson } from './http.ts';

const routerVersion = (
  JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
    version: string;
  }
).version;

export function createRouterServer(
  config: RouterLocalConfig,
  runsFile: string,
  runCommand = runCliCommand,
): http.Server {
  const isAllowedOrigin = (origin: string | undefined) =>
    originAllowed(origin, config.allowedOrigins);
  const instructions = createInstructionStore(
    path.join(path.dirname(runsFile), 'instructions.json'),
  );
  const prepare = (request: RouterRunRequest) => {
    const prepared = prepareRequest(request, config);
    if (!prepared.instructionId) return prepared;
    const saved = instructions.get(prepared.instructionId);
    if (!saved) throw new Error('Instructions not found');
    return { ...prepared, prompt: `${saved.text}\n\n${prepared.prompt}` };
  };
  const executePrompt = createExecutor(config, runCommand);
  const runs = createRunStore(runsFile, executePrompt, migrateLegacyRun);
  const handleRunRoute = createRunRoutes({ config, runs, prepare, executePrompt });

  const server = http.createServer(async (req, res) => {
    const origin = req.headers.origin;
    if (req.method === 'OPTIONS') {
      if (!isAllowedOrigin(origin)) {
        res.writeHead(403);
        res.end();
        return;
      }
      replyJson(res, 204, {}, origin);
      return;
    }

    if (origin && !isAllowedOrigin(origin)) {
      replyJson(res, 403, { error: 'Origin not allowed' });
      return;
    }

    const token = req.headers['x-router-token'];
    if (token !== config.pairingToken) {
      replyJson(res, 401, { error: 'Invalid or missing pairing token' }, origin);
      return;
    }

    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname.startsWith('/instructions/')) {
      await handleInstructionRoute(req, res, url, instructions, origin);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/health') {
      const providers = await getProvidersStatus();
      const body: RouterHealthResponse = {
        ok: true,
        version: routerVersion,
        workspaceDir: config.workspaceDir,
        providers,
      };
      replyJson(res, 200, body, origin);
      return;
    }

    if (await handleRunRoute(req, res, url, origin)) return;

    replyJson(res, 404, { error: 'Not found' }, origin);
  });

  server.once('close', () => {
    runs.stopAll();
  });
  return server;
}
