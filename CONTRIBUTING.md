# Contributing

Use Node.js 24 and pnpm 11.11.0. Fork the repository, create a focused branch, add a Changeset, and use test-driven development. Do not add live-network dependencies to normal tests; use fixtures under `packages/testing/fixtures`.

Before requesting review run `pnpm install --frozen-lockfile`, `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, and `pnpm build`. Provider implementations must satisfy the domain `DataProvider` contract. Format handlers must preserve bounded streaming, type inference, validation issues, and formula safety. Security-sensitive changes require explicit regression tests.

## Branches and CI

Open day-to-day pull requests against `development`. They run only the Linux quality gate (format, lint, typecheck, build, and the offline test suites). Pushes to `development` start no CI run. The full matrix (macOS zsh completion, exact-install on Linux, macOS, and Windows, and the advisory current-Node lane) runs for pull requests into `main`, pushes to `main`, and release tags. Promote `development` to `main` with a pull request before a release, so the full matrix runs once on the combined changes.
