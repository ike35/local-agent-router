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

export type RouterAttachment = {
  name: string;
  mimeType: string;
  dataBase64: string;
};

export type RouterRunRequest = {
  provider: AgentProviderId;
  prompt: string;
  systemPrompt?: string;
  feature?: string;
  stateless?: boolean;
  instructionId?: string;
  model?: string;
  effort?: AgentEffort;
  permissionMode?: 'supervised' | 'acceptEdits' | 'auto';
  promptLanguage?: string;
  workspaceDir?: string;
  targetFiles?: string[];
  timeoutMs?: number;
  attachments?: RouterAttachment[];
  /** @deprecated Use workspaceDir, targetFiles and an application-supplied prompt. */
  localSlide?: { projectDir: string; id: string };
};

/** Token counts the provider CLI reported for the run. Absent when the CLI does not report them. */
export type RouterTokenUsage = {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
  cacheWriteInputTokens?: number;
  reasoningTokens?: number;
};

export type RouterStatelessSupport = 'full' | 'partial' | 'none';

export type RouterRunDiagnostics = {
  provider: AgentProviderId;
  model?: string;
  feature?: string;
  statelessRequested: boolean;
  statelessSupported: boolean;
  statelessSupport: RouterStatelessSupport;
  systemPromptChars: number;
  userPromptChars: number;
  durationMs: number;
  usage?: RouterTokenUsage;
  limitation?: string;
};

export type RouterRunResponse = {
  ok: boolean;
  provider: AgentProviderId;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  steps?: AgentToolStep[];
  usage?: RouterTokenUsage;
  finishReason?: string;
  changedFiles?: string[];
  /** @deprecated Use changedFiles. */
  documentChanged?: boolean;
  diagnostics?: RouterRunDiagnostics;
};

export type RouterRunProgress = {
  type: 'started' | 'activity';
  at: number;
  stream?: 'stdout' | 'stderr';
};

export const DEFAULT_ROUTER_URL = 'http://127.0.0.1:25280';

export type RouterStartRunRequest = RouterRunRequest & {
  scope?: string;
  sessionId?: string;
  displayText?: string;
};

export type RouterRunJob = {
  id: string;
  provider: AgentProviderId;
  workspaceDir: string;
  scope: string;
  sessionId: string;
  displayText: string;
  status: 'running' | 'completed' | 'failed';
  createdAt: string;
  instructionId?: string;
  result?: RouterRunResponse;
  /** @deprecated Compatibility metadata for older clients. */
  localSlide?: { projectDir: string; id: string };
};

export type RouterInstructions = {
  id: string;
  text: string;
  updatedAt: string;
};
