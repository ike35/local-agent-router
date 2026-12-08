export { createRouterServer } from './api/server.ts';
export { startRouterServer } from './cli.ts';
import { startRouterServer } from './cli.ts';

if (import.meta.url === `file://${process.argv[1]}`) startRouterServer();
