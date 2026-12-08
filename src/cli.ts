import fs from 'node:fs';
import path from 'node:path';
import { runtimeOptions } from './config/runtime.ts';
import { loadOrCreateConfig } from './config/config.ts';
import { createRouterServer } from './api/server.ts';
import { createTestUiServer } from './api/test-ui.ts';

const HOST = '127.0.0.1';

export function startRouterServer(): void {
  const runtime = runtimeOptions();
  const config = loadOrCreateConfig(runtime.configDir, runtime.legacyDir);
  if (runtime.allowedOrigins) config.allowedOrigins = runtime.allowedOrigins;
  fs.mkdirSync(config.workspaceDir, { recursive: true });
  const server = createRouterServer(config, path.join(runtime.configDir, 'runs.json'));

  server.listen(runtime.port, HOST, () => {
    console.log(`[local-agent-router] listening on http://${HOST}:${runtime.port}`);
    console.log(`[local-agent-router] workspace: ${config.workspaceDir}`);
    console.log(`[local-agent-router] pairing token: ${config.pairingToken}`);
  });

  createTestUiServer().listen(runtime.testUiPort, HOST, () => {
    console.log(`[local-agent-router] test UI: http://${HOST}:${runtime.testUiPort}`);
  });
}

if (import.meta.url === `file://${process.argv[1]}`) startRouterServer();
