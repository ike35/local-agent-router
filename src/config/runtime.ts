import os from 'node:os';
import path from 'node:path';
import { originPattern } from './origins.ts';

function integer(value: string | undefined, fallback: number, name: string, max: number, min = 1) {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) throw new Error(`Invalid ${name}`);
  return parsed;
}

export function runtimeOptions(env: NodeJS.ProcessEnv = process.env, homeDir = os.homedir()) {
  const value = (name: string) =>
    env[`LOCAL_AGENT_ROUTER_${name}`] ?? env[`OPEN_STUDIO_ROUTER_${name}`];
  const allowedOrigins = env.LOCAL_AGENT_ROUTER_ALLOWED_ORIGINS?.split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  if (allowedOrigins) for (const origin of allowedOrigins) originPattern(origin);
  return {
    port: integer(value('PORT'), 25280, 'API port', 65535),
    testUiPort: integer(value('TEST_UI_PORT'), 25281, 'test UI port', 65535),
    timeoutMs: integer(value('TIMEOUT_MS'), 300_000, 'timeout', 2_147_483_647, 0),
    configDir: env.LOCAL_AGENT_ROUTER_CONFIG_DIR ?? path.join(homeDir, '.local-agent-router'),
    legacyDir: env.LOCAL_AGENT_ROUTER_CONFIG_DIR ? undefined : path.join(homeDir, '.open-studio'),
    allowedOrigins,
  };
}
