# Architecture

Local Agent Router separates application instructions from transport, execution, and storage. A caller can use any workspace and owns the task's domain-specific rules.

## Repository layout

```text
src/
  cli.ts                    Process startup and local listeners
  index.ts                  Public client and protocol exports
  api/                      HTTP authentication, routes, CORS and test-page serving
  client/                   Typed HTTP client and shared request/response contracts
  config/                   Configuration, environment variables and allowed origins
  providers/                CLI detection, model discovery, arguments and output parsing
  runtime/                  Request validation, workspace checks and process execution
  storage/                  Private JSON persistence, instructions and job lifecycle
  compat/                   Legacy client and configuration adapters
  server.ts                 Compatibility entry point
  client.ts                 Compatibility re-export
  protocol.ts               Compatibility re-export
tests/                      API, storage, configuration and compatibility tests
examples/                   Small executable clients
docs/                       Design and API workflows
web/                        Standalone connection test page
```

The short compatibility entry files preserve existing source imports. New code should import the public `src/index.ts` client or the relevant module directly.

## Request flow

1. The API checks browser origin and pairing token.
2. Runtime validation resolves the workspace, tracked files, permissions and timeout.
3. If `instructionId` is present, the API resolves the caller's saved instructions and combines them with that task's prompt.
4. A one-shot request waits for execution. A background request saves the prepared request and returns its job ID immediately.
5. The runtime invokes the provider's CLI and optionally compares tracked files before and after execution.
6. Background results are persisted and can be retrieved after the client disconnects.

Provider code handles CLI-specific behavior. Runtime code handles execution. Storage code knows neither slide layouts nor application-specific prompts.

## Caller-owned instructions

An application registers reusable text through `PUT /instructions/:id`, then refers to it through the request's `instructionId`. IDs are caller-defined; prefixing them with an application and resource name avoids accidental collisions.

Instruction text is data in the user's private `instructions.json`, not a template shipped inside this repository. Every accepted background job stores a snapshot of its prepared request in `runs.json`. Updating or deleting saved instructions affects future jobs only.

`GET /runs/:id` returns job metadata and results without the stored request snapshot. `GET /instructions/:id` requires the pairing token and returns the saved text. Saved instructions are available to the user and authorized local clients; this mechanism does not hide a prompt from the device executing it.

A restart preserves saved instructions and finished jobs. Previously running jobs are marked failed, rather than replayed automatically.

## Open Studio

Open Studio supplies its own slide instructions through the generic instructions API. It also supplies the workspace, tracked files, scope and timeout, and independently watches files to update its canvas.

The legacy adapter translates older Slide request fields and lookup parameters. It preserves the caller's prompt unchanged and contains no built-in slide-authoring template. Older clients that depended on a Router-supplied template should update to send their complete instructions.

## Development checks

- `npm run typecheck`: validate source and tests.
- `npm test`: run API, persistence, workspace, instructions and compatibility tests.
- `npm run format:check`: check consistent formatting.
- `npm run format`: format source, tests, documentation and examples.
