import { setTimeout } from 'node:timers/promises';

const baseUrl = (process.env.LOCAL_AGENT_ROUTER_URL || 'http://127.0.0.1:25280').replace(
  /\/+$/,
  '',
);
const token = process.env.LOCAL_AGENT_ROUTER_TOKEN;
if (!token)
  throw new Error('Set LOCAL_AGENT_ROUTER_TOKEN to the pairing token shown by the router.');

async function request(route, body) {
  const response = await fetch(baseUrl + route, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      'X-Router-Token': token,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `Router error (${response.status})`);
  return data;
}

const health = await request('/health');
const provider = health.providers.find((candidate) => candidate.cliFound);
if (!provider) throw new Error('No supported agent CLI was detected.');
let job = await request('/runs', {
  provider: provider.id,
  scope: 'example/workspace-summary',
  permissionMode: 'supervised',
  prompt:
    'Inspect the current workspace without modifying any files. Give a short summary of its purpose and structure.',
});
console.log(`Started ${job.id} with ${provider.name}.`);
while (job.status === 'running') {
  await setTimeout(1000);
  job = await request(`/runs/${encodeURIComponent(job.id)}`);
}
console.log(job.result?.ok ? job.result.stdout : job.result?.stderr);
if (!job.result?.ok) process.exitCode = 1;
