# Local Agent Router

**Run your installed AI coding agents through a local HTTP API.**

Connect a desktop app, browser client, editor, script, or development tool to Claude Code, OpenAI Codex CLI, or Antigravity CLI. The router uses each CLI's existing installation and sign-in, and executes tasks on the computer running the router.

```text
Your application  ── local HTTP ──▶  Local Agent Router  ──▶  Installed agent CLI
                                      127.0.0.1
```

The router provides provider discovery, one-shot requests, background jobs, cancellation, and optional file change tracking. Application-specific instructions are supplied by the caller, either in the prompt or through the saved-instructions API. Workspaces do not need a particular framework, package name, directory layout, or even a `package.json`.

## Requirements

- Node.js 22.6 or newer.
- At least one supported CLI installed and signed in: `claude`, `codex`, or `agy`.

The router detects commands available on its `PATH`. You do not need to install every provider.

## Quick start

```sh
git clone https://github.com/ike35/local-agent-router.git
cd local-agent-router
npm ci
npm start
```

Default endpoints:

- API: `http://127.0.0.1:25280`
- Connection test page: `http://127.0.0.1:25281`

On first start, the router creates `~/.local-agent-router/config.json` with a random pairing token and `~/AgentWorkspace` as the default working directory. The token is printed in the local terminal. Pass it in the `X-Router-Token` header on every API request.

The test page accepts the router URL and token, shows available providers and models, and can run a test prompt. It keeps the token in the current tab's memory only.

## Configuration

A configuration file contains:

```json
{
  "pairingToken": "your-existing-pairing-token",
  "workspaceDir": "/absolute/path/to/workspace",
  "allowedOrigins": ["https://your-app.example"]
}
```

Local browser origins (`localhost`, `127.0.0.1`, and `::1`) are supported by default. Add the exact origins of hosted browser clients to `allowedOrigins`. A pattern such as `https://*.example.com` permits subdomains. Requests still require the pairing token. Server-side clients do not need an origin entry.

| Environment variable                 | Default                 | Purpose                                                     |
| ------------------------------------ | ----------------------- | ----------------------------------------------------------- |
| `LOCAL_AGENT_ROUTER_PORT`            | `25280`                 | API port                                                    |
| `LOCAL_AGENT_ROUTER_TEST_UI_PORT`    | `25281`                 | Connection test page port                                   |
| `LOCAL_AGENT_ROUTER_TIMEOUT_MS`      | `300000`                | Default CLI timeout; `0` disables it                        |
| `LOCAL_AGENT_ROUTER_CONFIG_DIR`      | `~/.local-agent-router` | Configuration and persisted job directory                   |
| `LOCAL_AGENT_ROUTER_ALLOWED_ORIGINS` | Configuration file      | Comma-separated browser origins; overrides `allowedOrigins` |

Restart the router after changing configuration or environment variables. Explicit configuration directories use their own settings and do not import settings from other applications.

## HTTP API

Every request requires:

```http
X-Router-Token: <pairing token>
```

Requests with a JSON body also require `Content-Type: application/json`.

| Endpoint                               | Purpose                                                             |
| -------------------------------------- | ------------------------------------------------------------------- |
| `GET /health`                          | Return the package version, providers, models and default workspace |
| `POST /run`                            | Execute a request and wait for the result                           |
| `POST /runs`                           | Start a background job and return HTTP 202 immediately              |
| `GET /runs/:id`                        | Retrieve a job's status and result                                  |
| `GET /runs?scope=...&workspaceDir=...` | Retrieve the latest job for a scope and workspace                   |
| `POST /runs/:id/stop`                  | Abort an active background job                                      |
| `PUT /instructions/:id`                | Save caller-supplied reusable instructions                          |
| `GET /instructions/:id`                | Read saved instructions                                             |
| `DELETE /instructions/:id`             | Remove saved instructions                                           |

### Model discovery

`GET /health` lists each provider's models.

- **Claude Code** has no command that lists models, so the router reports the aliases `fable`, `opus`, `sonnet`, and `haiku`; Claude Code resolves each to the latest model available to the account. If `~/.claude/settings.json` (or `$CLAUDE_CONFIG_DIR/settings.json`) sets `availableModels`, only those entries are listed, in that order. Otherwise a custom `model` from that file is added after the aliases. Set `LOCAL_AGENT_ROUTER_CLAUDE_MODELS` to a comma-separated list of extra aliases or full model names to add more.
- **Codex** models are read from `models_cache.json` in `$CODEX_HOME` (default `~/.codex`). Codex refreshes that file itself, so run `codex` once if only `Default` appears.
- **Antigravity** models come from `agy models`, cached for five minutes.

The list is not filtered by login status or plan. Models the account cannot use fail when run.

### Request fields

Both execution endpoints accept:

| Field            | Required    | Purpose                                                      |
| ---------------- | ----------- | ------------------------------------------------------------ |
| `provider`       | Yes         | `claude`, `codex`, or `agy`                                  |
| `prompt`         | Yes         | Task for the selected CLI                                    |
| `systemPrompt`   | No          | Optional system prompt for the request                       |
| `feature`        | No          | Optional caller feature key for diagnostics and attribution  |
| `stateless`      | No          | Run in an isolated, non-resumed stateless mode when `true`   |
| `instructionId`  | No          | ID of caller-supplied instructions to prepend to the task    |
| `workspaceDir`   | No          | Absolute working directory; defaults to configured workspace |
| `model`          | No          | Provider model ID, as reported by `/health`                  |
| `effort`         | No          | `minimal`, `low`, `medium`, `high`, `xhigh`, or `max`        |
| `permissionMode` | Recommended | `supervised`, `acceptEdits`, or `auto`                       |
| `promptLanguage` | No          | Response language hint, such as `en` or `zh-TW`              |
| `targetFiles`    | No          | Up to 100 workspace-relative files to check for changes      |
| `timeoutMs`      | No          | Request timeout in milliseconds; `0` disables it             |

Always pass `permissionMode` explicitly. Omitting it preserves the existing automatic permission behavior. The router passes the requested mode to the provider; background requests do not automatically gain edit permissions.

`targetFiles` can include files that do not exist yet. Path traversal and symlinks escaping the workspace are rejected. This field tracks changes; it does not restrict the CLI's access to other files. The provider's sandbox and permission mode control that access.

When `stateless: true` is set, the router executes the CLI in an isolated empty temporary directory (never the configured workspace), disables session persistence and workspace/skill/MCP loading where the provider CLI supports it, and rejects `targetFiles`. Provider support for stateless mode varies:

- **Claude Code (`claude`)**: Full support (`statelessSupported: true`, `statelessSupport: "full"`). Uses `--safe-mode --tools "" --no-session-persistence --strict-mcp-config --disable-slash-commands --system-prompt ... --permission-mode dontAsk`.
- **Codex (`codex`)**: Partial support (`statelessSupported: false`, `statelessSupport: "partial"`). Uses `--ephemeral --ignore-user-config --ignore-rules --sandbox read-only` and disables optional tools (`shell_tool`, `unified_exec`, `view_image`, `apps`, `browser_use`, `computer_use`, `image_generation`, `hooks`, `sleep_tool`, `goals`), but Codex CLI still loads its built-in agent instructions and core tool schemas.
- **Antigravity (`agy`)**: Partial support (`statelessSupported: false`, `statelessSupport: "partial"`). Uses `--mode plan --disable-slash-commands --new-project`, but Antigravity CLI does not support replacing its built-in system prompt, disabling built-in tools, or disabling session persistence.

### One-shot requests

`POST /run` waits for the CLI to finish, then returns `ok`, `provider`, `exitCode`, `stdout`, `stderr`, and `durationMs`. Every provider (`claude`, `codex`, `agy`) returns the tool `steps` it ran. When the CLI reports token counts, `usage` contains `inputTokens` and `outputTokens`. The input total includes cached prompt tokens. The optional `cachedInputTokens`, `cacheWriteInputTokens`, and `reasoningTokens` fields report the CLI's counts for the entire run, including an explicitly reported zero. When available, `finishReason` contains the CLI's stop reason. Responses also include `diagnostics` (`provider`, `model`, `feature`, `statelessRequested`, `statelessSupported`, `statelessSupport`, `systemPromptChars`, `userPromptChars`, `durationMs`, `usage`, and `limitation` when applicable). If `targetFiles` was supplied, `changedFiles` lists the relative paths whose contents changed, including created or deleted files.

Send `Accept: application/x-ndjson` to receive newline-delimited progress events during a one-shot run. The stream starts with `{ "type": "started", "at": 0 }`, emits throttled `{ "type": "activity", "stream": "stdout", "at": 0 }` or `stderr` events when the CLI writes output, and ends with `{ "type": "result", "result": { ... } }`. Errors after streaming begins use `{ "type": "error", "error": "..." }`. Timestamps are Unix milliseconds. Activity events reveal no CLI output text. Without the Accept header, `/run` keeps its existing JSON response.

A CLI failure can return HTTP 200 with `ok: false`. Invalid requests, authentication failures and process errors use non-200 status codes.

### Background jobs

`POST /runs` accepts the common fields plus:

| Field         | Required | Purpose                                                                                   |
| ------------- | -------- | ----------------------------------------------------------------------------------------- |
| `scope`       | No       | Caller-defined key, such as `report/monthly` or `project/build`; defaults to a unique key |
| `sessionId`   | No       | Caller-defined conversation or session identifier                                         |
| `displayText` | No       | Short request label; defaults to the first 200 prompt characters                          |

Example:

```json
{
  "provider": "codex",
  "prompt": "Update the report one section at a time, keeping it readable after each save.",
  "workspaceDir": "/absolute/path/to/project",
  "targetFiles": ["reports/monthly.md"],
  "scope": "report/monthly",
  "permissionMode": "auto",
  "timeoutMs": 0
}
```

The response contains a job `id`, canonical `workspaceDir`, `scope`, `provider`, `createdAt`, and `status`. Statuses are `running`, `completed`, and `failed`. A finished job includes its execution `result`.

Only one running job is allowed for a given workspace and scope. Different workspaces can use the same scope independently. Use the scope lookup endpoint after a browser reload to recover an existing job instead of starting it again.

The router owns background tasks after acceptance: disconnecting the HTTP client does not stop them. Jobs are saved in `~/.local-agent-router/runs.json`; up to 40 finished jobs are retained, alongside active jobs. A Router restart marks interrupted jobs failed and does not automatically rerun them.

### Saved instructions

Register your application's instructions once, or update them when they change:

```ts
await client.saveInstructions('my-app/report-writer', 'Write each report section separately.');
const job = await client.startRun({
  provider: 'codex',
  instructionId: 'my-app/report-writer',
  prompt: 'Write this month’s report.',
  scope: 'report/monthly',
  permissionMode: 'auto',
});
```

The HTTP equivalent is `PUT /instructions/my-app%2Freport-writer` with a JSON body `{ "text": "..." }`. IDs can contain `/` when URL-encoded. Instruction endpoints require the same pairing token as execution requests.

Saved instructions live in `~/.local-agent-router/instructions.json`. Each accepted background job stores its complete prepared request privately in `runs.json`, including the instruction text used for that job. Later instruction changes do not alter an active job. Request snapshots are not included in job API responses.

No product-specific prompt is built into the Router. The executing user and authorized local clients can inspect the received instructions.

## Node.js and TypeScript clients

```sh
export LOCAL_AGENT_ROUTER_TOKEN="your-pairing-token"
npm run example
npm run example:background
```

These examples execute real CLI requests and use the selected provider's account. `LOCAL_AGENT_ROUTER_URL` optionally overrides the default API URL. Run them on the same computer as the router; `127.0.0.1` refers to the machine making the request.

See [`examples/quick-start.mjs`](examples/quick-start.mjs) and [`examples/background-task.mjs`](examples/background-task.mjs). TypeScript applications can use `AgentRouterClient` from `src/client.ts` and request/response types from `src/protocol.ts`. This repository is not currently published as an npm package.

## Compatibility

New integrations should use the generic workspace, scope, tracked-file, timeout, and saved-instructions fields described above. Application-specific instructions and UI behavior belong to the calling application.

Compatibility adapters keep older configuration and request formats working without adding product-specific instructions to prompts. Existing configuration is migrated on first startup with the default configuration directory; the old files are left intact. Generic `LOCAL_AGENT_ROUTER_*` environment variables take precedence over legacy aliases.

## Security and permissions

- The API and test page bind to loopback, not a public network interface.
- Pairing configuration and saved jobs are restricted to the current user where file modes are supported. Do not commit tokens, prompts, or job history to your repository.
- Browser origins must be local or explicitly allowed; every API request still needs a valid token. Do not embed a private pairing token in a public website's source.
- Tasks run through the selected CLI. That CLI may send task content to its provider according to its account settings and terms.
- A working directory is not an operating-system sandbox. Review the CLI's own permissions before allowing edits.
- The CLI inherits the router process environment. Avoid exposing unrelated secrets through that environment.
- Request prompts are not printed to Router logs. Background request snapshots, labels, results and caller-supplied instructions are persisted locally for recovery.

## Troubleshooting

- **Offline:** confirm `npm start` is running and the URL and pairing token match.
- **Provider not detected:** install and sign in to its CLI, check its command on the router's `PATH`, then restart.
- **Origin not allowed:** add the browser application's origin to `allowedOrigins` and restart.
- **Port in use:** change the API and test-page port variables, then update the client URL.
- **CLI request fails:** check the CLI's sign-in and usage limits, and test it directly in the same environment.

## Project structure

Code is grouped by responsibility under `src/api`, `src/client`, `src/config`, `src/providers`, `src/runtime`, `src/storage` and `src/compat`. Tests, examples, documentation and the test page have separate top-level directories. See [Architecture](docs/architecture.md) for the layout and instruction lifecycle.

## Development

```sh
npm ci
npm run typecheck
npm test
npm run format:check
npm start
```

## License

[MIT](LICENSE).
