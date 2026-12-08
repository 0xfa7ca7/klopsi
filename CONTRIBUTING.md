# Contributing

Use Node.js 24 and pnpm 11.11.0. Fork the repository, create a focused branch, add a Changeset, and use test-driven development. Do not add live-network dependencies to normal tests; use fixtures under `packages/testing/fixtures`.

Before requesting review run `pnpm install --frozen-lockfile`, `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, and `pnpm build`. Provider implementations must satisfy the domain `DataProvider` contract. Format handlers must preserve bounded streaming, type inference, validation issues, and formula safety. Security-sensitive changes require explicit regression tests.

## Branches and CI

Day-to-day work happens on `development`: branch from it and open pull requests against it. Nothing on `development` starts CI, so run `pnpm check` locally before you push. CI runs only for pull requests into `main`, pushes to `main`, and release tags, and it always runs the full matrix: the quality gate, macOS zsh completion, exact-install on Linux, macOS, and Windows, and the advisory current-Node lane. Promote `development` to `main` with a pull request; releases are tagged from `main`.
