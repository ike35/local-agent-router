import {
  DEFAULT_ROUTER_URL,
  type RouterHealthResponse,
  type RouterRunRequest,
  type RouterRunResponse,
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

  async runPrompt(payload: RouterRunRequest, signal?: AbortSignal): Promise<RouterRunResponse> {
    const res = await fetch(`${this.baseUrl}/run`, {
      method: 'POST',
      headers: this.buildHeaders(true),
      body: JSON.stringify(payload),
      signal,
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error((body as { error?: string }).error || `Router run error (${res.status})`);
    }
    return (await res.json()) as RouterRunResponse;
  }
}
