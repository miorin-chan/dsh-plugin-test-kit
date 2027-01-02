# Agent Guidelines

Package-specific rules for `@miorin/dsh-plugin-test-kit`, supplementing the enclosing workspace `AGENTS.md`,
`AGENTS.local.md`, and `packages/AGENTS.md`.

## Scope

- `@miorin/dsh-plugin-test-kit` is a zero-runtime-dependency development/test package for DSH plugins.
  Keep it within the scope and invariants recorded in [DESIGN.md](DESIGN.md).
- Keep plugin-specific host fixtures and product assertions in consumer repositories.

## Project documentation

- `README.md` is for consumers and prefers English; `README.zh.md` is its Chinese version.
- [DESIGN.md](DESIGN.md) is the product design entry point in Chinese.
- `CHANGELOG.md` records changes for each release.

## Implementation

- Keep `dependencies` absent and mark `react`, `react-dom`, and `jsdom` as optional `peerDependencies`.
- Published declarations under `dist/*.d.ts` must not import or leak `@deepseek-ai/*`, `react`, `react-dom`,
  or `jsdom` ambient declarations.
- Never replace real React hook execution with a fake hooks runner.
- Run `pnpm run check` (`build`, `typecheck`, `test:unit`, and `build.mts --check`) and `pnpm pack --dry-run`.
