import {
  DEFAULT_ROUTER_URL,
  type RouterHealthResponse,
  type RouterRunRequest,
  type RouterRunProgress,
  type RouterRunResponse,
  type RouterStartRunRequest,
  type RouterRunJob,
  type RouterInstructions,
} from './protocol.ts';

export class AgentRouterClient {
  private readonly baseUrl: string;
  private readonly pairingToken: string;

  constructor(baseUrl = DEFAULT_ROUTER_URL, pairingToken = '') {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.pairingToken = pairingToken.trim();
  }

  private buildHeaders(withJson = false): Record<string, string> {
    const headers: Record<string, string> = {};
    if (this.pairingToken) {
      headers['X-Router-Token'] = this.pairingToken;
    }
    if (withJson) {
      headers['Content-Type'] = 'application/json';
    }
    return headers;
  }

  async checkHealth(signal?: AbortSignal): Promise<RouterHealthResponse> {
    const res = await fetch(`${this.baseUrl}/health`, {
      method: 'GET',
      headers: this.buildHeaders(),
      signal,
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error((body as { error?: string }).error || `Router error (${res.status})`);
    }
    return (await res.json()) as RouterHealthResponse;
  }

  async runPrompt(
    payload: RouterRunRequest,
    signal?: AbortSignal,
    onProgress?: (event: RouterRunProgress) => void,
  ): Promise<RouterRunResponse> {
    const res = await fetch(`${this.baseUrl}/run`, {
      method: 'POST',
      headers: {
        ...this.buildHeaders(true),
        ...(onProgress ? { Accept: 'application/x-ndjson' } : {}),
      },
      body: JSON.stringify(payload),
      signal,
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error((body as { error?: string }).error || `Router run error (${res.status})`);
    }
    if (
      !onProgress ||
      !res.headers.get('content-type')?.includes('application/x-ndjson') ||
      !res.body
    )
      return (await res.json()) as RouterRunResponse;
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let result: RouterRunResponse | undefined;
    const consume = (line: string) => {
      if (!line.trim()) return;
      const event = JSON.parse(line) as {
        type: string;
        at?: number;
        stream?: 'stdout' | 'stderr';
        result?: RouterRunResponse;
        error?: string;
      };
      if (event.type === 'started' || event.type === 'activity')
        onProgress({ type: event.type, at: event.at ?? Date.now(), stream: event.stream });
      if (event.type === 'result') result = event.result;
      if (event.type === 'error') throw new Error(event.error || 'Agent run failed');
    };
    while (true) {
      const { done, value } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        consume(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf('\n');
      }
      if (done) break;
    }
    if (buffer.trim()) consume(buffer);
    if (!result) throw new Error('Agent run ended without a result');
    return result;
  }
  private async runRequest<T>(
    route: string,
    body?: unknown,
    method = body === undefined ? 'GET' : 'POST',
  ): Promise<T> {
    const response = await fetch(`${this.baseUrl}${route}`, {
      method,
      headers: this.buildHeaders(body !== undefined),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Router error (${response.status})`);
    return data as T;
  }

  saveInstructions(id: string, text: string): Promise<RouterInstructions> {
    return this.runRequest(`/instructions/${encodeURIComponent(id)}`, { text }, 'PUT');
  }

  getInstructions(id: string): Promise<RouterInstructions> {
    return this.runRequest(`/instructions/${encodeURIComponent(id)}`);
  }

  deleteInstructions(id: string): Promise<{ ok: boolean }> {
    return this.runRequest(`/instructions/${encodeURIComponent(id)}`, undefined, 'DELETE');
  }

  startRun(payload: RouterStartRunRequest): Promise<RouterRunJob> {
    return this.runRequest('/runs', payload);
  }

  getRun(id: string): Promise<RouterRunJob> {
    return this.runRequest(`/runs/${encodeURIComponent(id)}`);
  }

  findRun(scope: string, workspaceDir?: string): Promise<RouterRunJob | null> {
    const query = new URLSearchParams({ scope });
    if (workspaceDir) query.set('workspaceDir', workspaceDir);
    return this.runRequest(`/runs?${query}`);
  }

  /** @deprecated Use findRun(scope, workspaceDir). */
  findSlideRun(slide: NonNullable<RouterRunRequest['localSlide']>): Promise<RouterRunJob | null> {
    return this.runRequest(`/runs?${new URLSearchParams(slide)}`);
  }

  stopRun(id: string): Promise<{ ok: boolean }> {
    return this.runRequest(`/runs/${encodeURIComponent(id)}/stop`, {});
  }
}
