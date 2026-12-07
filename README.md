# Local Agent Router

**Connect Open Studio to AI coding agents already installed on your computer.**

Local Agent Router is a small local server that lets [Open Studio](https://open-studio.cc) send a task to your own Claude Code, OpenAI Codex CLI, or Antigravity CLI. Your agent runs on your computer, using its own installation and sign-in.

It is a **local agent bridge**, not a hosted AI service or a general model API proxy. You bring the agent CLI and its account.

## How it works

```text
Open Studio in your browser  ──HTTP on your computer──▶  Local Agent Router  ──▶  Your installed agent CLI
                                                         127.0.0.1
```

The router listens on loopback (`127.0.0.1`). Open Studio talks directly to it from your browser; prompts are not relayed through an Open Studio application server by this router.

## Requirements

- Node.js 22.6 or newer
- One or more supported agent CLIs installed and signed in:
  - [Claude Code](https://code.claude.com/docs/en/overview) — command: `claude`
  - [OpenAI Codex CLI](https://github.com/openai/codex) — command: `codex`
  - [Google Antigravity CLI](https://antigravity.google/docs/cli/tutorial/) — command: `agy`

Follow each provider's official setup instructions to install and sign in. Router only detects commands available on your `PATH`; you do not need to install every agent.

## Quick start

```sh
git clone https://github.com/ike35/local-agent-router.git
cd local-agent-router
npm ci
npm start
```

The router starts two local services:

- API: `http://127.0.0.1:25280`
- Connection test page: `http://127.0.0.1:25281`

On first start, it creates `~/.open-studio/router.json` with a random pairing token and a default workspace at `~/OpenWorkspace`. The token is printed in the terminal so you can paste it into Open Studio or the test page. Treat it like a password and do not share it.

To use another workspace, stop the router, edit `workspaceDir` in `~/.open-studio/router.json`, and restart it. The router creates the directory if it does not exist.

## Connect to Open Studio

1. Keep `npm start` running on your computer.
2. Open [Open Studio](https://open-studio.cc) and sign in.
3. Go to **Settings → Local Agent Router**.
4. Enter `http://127.0.0.1:25280` as the Router URL.
5. Paste the pairing token printed in the router terminal.
6. Select an agent that shows **Ready**, then choose **Test Connection**.

You can also open `http://127.0.0.1:25281` to use the standalone test page. It has the same connection settings, shows detected agents and models, and can run a test prompt. The page keeps the token in the current tab's memory only; it does not save it to browser storage.

## Connect from your own Node.js app

The API is a small HTTP interface. This runnable example checks the router, picks the first installed agent, sends a supervised test prompt, and prints the result.

Set the token in your environment without committing it to your project, then run the sample. The sample sends a real prompt to your selected CLI and may use its account quota or incur API charges, depending on that provider's terms:

```sh
export LOCAL_AGENT_ROUTER_TOKEN="your-pairing-token"
npm run example
```

In PowerShell:

```powershell
$env:LOCAL_AGENT_ROUTER_TOKEN = "your-pairing-token"
npm run example
```

Run the Node.js app on the **same computer** as the router; `127.0.0.1` always means the machine making the request. `LOCAL_AGENT_ROUTER_URL` is optional and defaults to `http://127.0.0.1:25280`. A hosted server cannot use this address to reach a user's computer.

```js
const baseUrl = (process.env.LOCAL_AGENT_ROUTER_URL || 'http://127.0.0.1:25280')
  .replace(/\/+$/, '');
const token = process.env.LOCAL_AGENT_ROUTER_TOKEN;

if (!token) throw new Error('Set LOCAL_AGENT_ROUTER_TOKEN first.');

const headers = { 'X-Router-Token': token };
const healthResponse = await fetch(`${baseUrl}/health`, { headers });
if (!healthResponse.ok) {
  throw new Error(`Router health check failed: HTTP ${healthResponse.status}`);
}

const health = await healthResponse.json();
const agent = health.providers.find((provider) => provider.cliFound);
if (!agent) throw new Error('No supported agent CLI was detected.');

const runResponse = await fetch(`${baseUrl}/run`, {
  method: 'POST',
  headers: { ...headers, 'Content-Type': 'application/json' },
  body: JSON.stringify({
    provider: agent.id,
    prompt: 'Reply with exactly: Local Agent Router is connected.',
    permissionMode: 'supervised',
  }),
});

if (!runResponse.ok) {
  throw new Error(`Agent request failed: HTTP ${runResponse.status}`);
}

const result = await runResponse.json();
console.log(result.ok ? result.stdout : result.stderr);
```

Save the snippet as `examples/quick-start.mjs`, or copy it into a Node.js application. The example uses Node's built-in `fetch` and requires no extra packages. Keep the pairing token in a server-side environment variable; do not embed it in a public website's frontend code.

For TypeScript projects, `src/client.ts` exports `AgentRouterClient`, and `src/protocol.ts` exports the request and response types. This repository is not currently published as an npm package.

## HTTP API

Every request must include the pairing token:

```http
X-Router-Token: <your pairing token>
```

### `GET /health`

Returns router version, configured working directory, and detected agents with model options.

### `POST /run`

Request fields:

| Field | Required | Description |
| --- | --- | --- |
| `provider` | Yes | `claude`, `codex`, or `agy` |
| `prompt` | Yes | Task to send to the selected CLI |
| `model` | No | Model ID reported by `/health` |
| `effort` | No | `minimal`, `low`, `medium`, `high`, `xhigh`, or `max` |
| `permissionMode` | Recommended | `supervised`, `acceptEdits`, or `auto` |
| `promptLanguage` | No | Response language hint, such as `en` or `zh-TW` |

Always pass `permissionMode` explicitly. If omitted, the current router uses the CLI's automatic permission mode.

Successful HTTP responses contain `ok`, `provider`, `exitCode`, `stdout`, `stderr`, and `durationMs`. A CLI that exits unsuccessfully can still return HTTP 200 with `ok: false`; connection, validation, and process errors use non-200 status codes.

## Security and permissions

- The API and test page bind to `127.0.0.1`, not a public network interface.
- Requests require a random pairing token stored in `~/.open-studio/router.json`.
- Browser CORS allows Open Studio domains, Cloudflare `workers.dev` subdomains, and local development origins. Other browser apps cannot call the API directly by default; the Node.js example does not use browser CORS.
- `workspaceDir` sets the CLI's working directory; it is **not an operating-system sandbox**. The selected CLI's own permissions determine what it can read or change.
- `acceptEdits` and `auto` can permit file changes. Use a workspace you trust, start with `supervised`, and review the permissions of your chosen CLI.
- The router starts the CLI with the current process environment. Keep sensitive environment variables out of the shell where you launch it when possible.
- Prompt text is not written to router logs. The log records the prompt length and run metadata.

## Troubleshooting

- **Router Offline:** make sure `npm start` is still running. Confirm the URL and pairing token, then test the connection again.
- **An agent says Not detected:** install and sign in to that CLI, confirm its command is on `PATH` in the same terminal, then restart the router.
- **A port is already in use:** choose unused ports with `OPEN_STUDIO_ROUTER_PORT` and `OPEN_STUDIO_ROUTER_TEST_UI_PORT`, then use the new API URL in Open Studio and the test page.
- **The test prompt fails:** check the CLI's own sign-in and usage limits. Try its command directly in a terminal before retrying through the router.

## Configuration

| Environment variable | Default | Description |
| --- | --- | --- |
| `OPEN_STUDIO_ROUTER_PORT` | `25280` | API port |
| `OPEN_STUDIO_ROUTER_TEST_UI_PORT` | `25281` | Test page port |
| `OPEN_STUDIO_ROUTER_TIMEOUT_MS` | `300000` | Maximum CLI run duration in milliseconds |

## Development

```sh
npm ci
npm run typecheck
npm start
```

## License

This repository does not have a license yet. Before making it public or inviting broader reuse, choose and add a license; until then, do not assume the code is licensed for reuse or redistribution.
