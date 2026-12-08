import fs from 'node:fs';
import http from 'node:http';

export function createTestUiServer() {
  return http.createServer((req, res) => {
    if (req.method !== 'GET' || (req.url !== '/' && req.url !== '/index.html')) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    try {
      const html = fs.readFileSync(new URL('../../web/test-ui.html', import.meta.url));
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      });
      res.end(html);
    } catch (error) {
      console.error('[local-agent-router] failed to load test UI:', error);
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Test UI could not be loaded.');
    }
  });
}
