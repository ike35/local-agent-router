import type http from 'node:http';
import type { InstructionStore } from '../storage/instruction-store.ts';
import { readJsonBody, replyJson } from './http.ts';

export async function handleInstructionRoute(
  request: http.IncomingMessage,
  response: http.ServerResponse,
  url: URL,
  store: InstructionStore,
  origin?: string,
) {
  const match = /^\/instructions\/([^/]+)$/.exec(url.pathname);
  if (!match) {
    replyJson(response, 404, { error: 'Not found' }, origin);
    return;
  }
  try {
    const id = decodeURIComponent(match[1]);
    if (request.method === 'PUT') {
      const payload = await readJsonBody<{ text?: unknown }>(request);
      const record = store.save(id, payload?.text as string);
      replyJson(response, 200, record, origin);
      return;
    }
    if (request.method === 'GET') {
      const record = store.get(id);
      replyJson(
        response,
        record ? 200 : 404,
        record ?? { error: 'Instructions not found' },
        origin,
      );
      return;
    }
    if (request.method === 'DELETE') {
      replyJson(response, 200, { ok: store.remove(id) }, origin);
      return;
    }
    replyJson(response, 405, { error: 'Method not allowed' }, origin);
  } catch (error) {
    replyJson(
      response,
      400,
      { error: error instanceof Error ? error.message : String(error) },
      origin,
    );
  }
}
