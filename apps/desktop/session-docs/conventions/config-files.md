# Configuration files

All paths start at the repository root.

| Setting | File |
| --- | --- |
| Runtime version and package manager | `.node-version` and the `packageManager` field of `package.json` |
| Scripts and workspace layout | `package.json` and `pnpm-workspace.yaml` |
| Desktop package dependencies | `apps/desktop/package.json` |
| Build entries and bundling | `scripts/build/product-build-entries.mts` and `vite.config.mts` |
| Test projects, TypeScript and lint | `vitest.config.ts`, `tsconfig.json` and `.eslintrc.cjs` |
| Database migrations | `apps/desktop/electron/session/drizzle.config.ts` |
| CI jobs | `.github/workflows/` |

For settings shared in a user's repository, see [worktrees](../workflows/worktrees.md).

Keep edits out of generated `dist/`, `release/` and `build/` directories unless
working on packaging or signing. Document session changes on the relevant
page in [this guide](../README.md).
