const baseUrl = (process.env.LOCAL_AGENT_ROUTER_URL || 'http://127.0.0.1:25280').replace(
  /\/+$/,
  '',
);
const token = process.env.LOCAL_AGENT_ROUTER_TOKEN;

if (!token) {
  throw new Error('Set LOCAL_AGENT_ROUTER_TOKEN to the pairing token shown by the router.');
}

const headers = { 'X-Router-Token': token };
const healthResponse = await fetch(`${baseUrl}/health`, { headers });
if (!healthResponse.ok) {
  const error = await healthResponse.json().catch(() => ({}));
  throw new Error(error.error || `Router health check failed: HTTP ${healthResponse.status}`);
}

const health = await healthResponse.json();
const agent = health.providers.find((provider) => provider.cliFound);
if (!agent) {
  throw new Error('No supported agent CLI was detected. Install and sign in to one first.');
}

console.log(`Connected. Using ${agent.name} (${agent.cliCommand}).`);
const runResponse = await fetch(`${baseUrl}/run`, {
  method: 'POST',
  headers: { ...headers, 'Content-Type': 'application/json' },
  body: JSON.stringify({
    provider: agent.id,
    prompt: 'Reply with exactly: Local Agent Router is connected.',
    permissionMode: 'supervised',
  }),
});

const result = await runResponse.json().catch(() => ({}));
if (!runResponse.ok) {
  throw new Error(result.error || `Agent request failed: HTTP ${runResponse.status}`);
}

console.log(result.ok ? result.stdout : result.stderr);
console.log(`Finished in ${result.durationMs} ms.`);
if (!result.ok) process.exitCode = 1;
