import { originPattern } from './origins.ts';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LEGACY_ALLOWED_ORIGINS } from '../compat/open-studio.ts';

export type RouterLocalConfig = {
  pairingToken: string;
  workspaceDir: string;
  allowedOrigins?: string[];
};

function readConfig(file: string): Partial<RouterLocalConfig> | undefined {
  try {
    const value: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new Error('Router configuration must be an object');
    return value as Partial<RouterLocalConfig>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

export function loadOrCreateConfig(
  configDir: string,
  legacyDir?: string,
  homeDir = os.homedir(),
): RouterLocalConfig {
  fs.mkdirSync(configDir, { recursive: true });
  const file = path.join(configDir, 'config.json');
  let input: Partial<RouterLocalConfig> | undefined;
  let migrated = false;
  input = readConfig(file);
  if (!input && legacyDir) {
    input = readConfig(path.join(legacyDir, 'router.json'));
    migrated = input !== undefined;
  }
  if (input && (typeof input.pairingToken !== 'string' || input.pairingToken.length < 16))
    throw new Error('Invalid pairing token in router configuration');
  if (
    input?.workspaceDir !== undefined &&
    (typeof input.workspaceDir !== 'string' || !path.isAbsolute(input.workspaceDir))
  )
    throw new Error('Invalid workspaceDir in router configuration');
  if (input?.allowedOrigins !== undefined && !Array.isArray(input.allowedOrigins))
    throw new Error('allowedOrigins must be an array');
  const allowedOrigins = input?.allowedOrigins ?? (migrated ? LEGACY_ALLOWED_ORIGINS : []);
  if (!Array.isArray(allowedOrigins)) throw new Error('allowedOrigins must be an array');
  for (const origin of allowedOrigins) originPattern(origin);
  const config: RouterLocalConfig = {
    pairingToken: input?.pairingToken ?? randomBytes(18).toString('base64url'),
    workspaceDir: input?.workspaceDir ?? path.join(homeDir, 'AgentWorkspace'),
    allowedOrigins,
  };
  if (!fs.existsSync(file))
    fs.writeFileSync(file, JSON.stringify(config, null, 2), { mode: 0o600, flag: 'wx' });
  try {
    fs.chmodSync(file, 0o600);
  } catch {}
  if (migrated && legacyDir) {
    const oldJobs = path.join(legacyDir, 'agent-runs.json');
    const jobs = path.join(configDir, 'runs.json');
    if (fs.existsSync(oldJobs) && !fs.existsSync(jobs))
      fs.writeFileSync(jobs, fs.readFileSync(oldJobs), { mode: 0o600, flag: 'wx' });
  }
  return config;
}
