# Local Agent Router

A small local companion server for [Open Studio](https://open-studio.cc). It lets Open Studio call AI coding agents installed and authorized on your own computer.

The router runs on your computer and only listens on `127.0.0.1`. Prompts and workspace files are sent to the AI CLI you select; the router does not provide AI accounts or send your content to an Open Studio server.

## Requirements

- Node.js 22.6 or newer
- At least one supported CLI installed and signed in:
  - [Claude Code](https://docs.anthropic.com/en/docs/claude-code/overview) (`claude`)
  - [OpenAI Codex CLI](https://github.com/openai/codex) (`codex`)
  - Antigravity CLI (`agy`)

The router checks which commands are available when Open Studio connects. You only need to install the agents you plan to use.

## Install and start

```sh
git clone https://github.com/ike35/local-agent-router.git
cd local-agent-router
npm install
npm start
```

The router API listens on `http://127.0.0.1:25280`. A local test page is also available at `http://127.0.0.1:25281`.

On first start, the router creates `~/.open-studio/router.json` with a random pairing token and a default workspace at `~/OpenWorkspace`. It prints the token once at startup so you can copy it into Open Studio. Keep the token private. The config file contains the token and should not be shared.

To choose a different workspace, edit the `workspaceDir` value in `~/.open-studio/router.json`, then restart the router. The directory is created automatically if it does not exist.

## Connect Open Studio

1. Sign in to [Open Studio](https://open-studio.cc).
2. Open **Settings → Local Agent Router**.
3. Set Router URL to `http://127.0.0.1:25280`.
4. Paste the pairing token printed by the router.
5. Select a detected agent and use **Test Connection**.

The browser talks directly to the router on your computer. Keep the router running while you use local agents from Open Studio. For local development, origins on `localhost` and `127.0.0.1` are also accepted.

## Permission modes

The router passes the selected permission mode through to the chosen CLI. `Full Auto` can allow an agent to change files in the configured workspace without asking for each edit. Only enable it for a workspace you trust, and review the behavior and permissions of your chosen CLI.

## Configuration

The router binds to `127.0.0.1` and uses port `25280` by default. Optional environment variables:

| Variable | Default | Purpose |
| --- | --- | --- |
| `OPEN_STUDIO_ROUTER_PORT` | `25280` | Local HTTP port |
| `OPEN_STUDIO_ROUTER_TEST_UI_PORT` | `25281` | Local test page port |
| `OPEN_STUDIO_ROUTER_TIMEOUT_MS` | `300000` | Maximum CLI run time in milliseconds |

The test page provides the **Local Agent Router** settings used by Open Studio: enter the router URL and pairing token, check detected agents, and optionally run a test prompt. The token is held only in the current tab's memory and is not saved by the page.

## HTTP API

Requests from Open Studio include the `X-Router-Token` header. The router currently allows browser origins used by Open Studio and local development.

- `GET /health` — router version, workspace path, and available agents
- `POST /run` — run an agent prompt in the configured workspace

Example request body:

```json
{
  "provider": "codex",
  "prompt": "Summarize the files in this workspace",
  "permissionMode": "supervised"
}
```

## Development

```sh
npm run typecheck
```

## License

No license has been selected for this standalone repository yet. Until a license is added, public visibility does not grant permission to reuse or redistribute the code.
