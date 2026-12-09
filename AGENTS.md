# Local Agent Router — Agent Rules

## Versioning

- Every change set in this repository must update the `version` in both `package.json` and `package-lock.json` before finishing. This includes documentation, tests, fixes, and API changes. Keep the two values identical.
- Use a patch bump for fixes and documentation, a minor bump for backward-compatible features or API additions, and a major bump for breaking API changes. If several edits are part of one unreleased change set, use one appropriate bump for the whole set.
- `GET /health` reports the package version. Do not replace it with a hardcoded version string. Update the version response test when changing version behavior.
- Document API additions, removals, and behavior changes in `README.md`. Preserve existing clients when practical.
- Keep public documentation and examples client-neutral. Describe compatibility in generic terms; put a client's setup and product-specific instructions in that client's own documentation. Preserve necessary compatibility code without promoting one client as the default use case.

## Verification

- Run `npm run typecheck`, `npm test`, and `npm run format:check` before finishing. If the shell's default Node.js is unavailable, use a working Node.js 22+ binary to run the same scripts.
