export const AGENT_PROVIDER_IDS = ['claude', 'codex', 'agy'] as const;
export type AgentProviderId = (typeof AGENT_PROVIDER_IDS)[number];

export const AGENT_EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type AgentEffort = (typeof AGENT_EFFORTS)[number];

export type AgentModelOption = {
  id: string;
  label: string;
  efforts: AgentEffort[];
};

export type AgentToolStep = {
  id: string;
  title: string;
  detail?: string;
  status: 'done' | 'error';
};

export type RouterProviderStatus = {
  id: AgentProviderId;
  name: string;
  cliCommand: string;
  cliFound: boolean;
  models?: AgentModelOption[];
};

export type RouterHealthResponse = {
  ok: true;
  version: string;
  workspaceDir: string;
  providers: RouterProviderStatus[];
};

export type RouterSettings = {
  routerUrl: string;
  pairingToken: string;
  defaultProvider: AgentProviderId;
  permissionMode: 'supervised' | 'acceptEdits' | 'auto';
};

export type RouterRunRequest = {
  provider: AgentProviderId;
  prompt: string;
  model?: string;
  effort?: AgentEffort;
  permissionMode?: 'supervised' | 'acceptEdits' | 'auto';
  promptLanguage?: string;
};

export type RouterRunResponse = {
  ok: boolean;
  provider: AgentProviderId;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  steps?: AgentToolStep[];
};

export const DEFAULT_ROUTER_URL = 'http://127.0.0.1:25280';
