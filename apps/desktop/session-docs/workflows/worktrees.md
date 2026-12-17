# Worktrees

## From a folder to a worktree

Use the [group and folder model](../../../../docs/design/concepts.md) to locate
the working directory on the selected machine. A folder can be used without
a Git checkout. When there is a worktree, resolve it from the current
workspace before applying Git operations.

- [Project provider creation](../../electron/session/main/core/projects/create-project-provider.ts) connects the filesystem, execution context and Git runtime.
- [Worktree operations](../../electron/session/main/core/git/worktree/mutations.ts) resolve the workspace and its Git state.
- [Workspace creation](../../electron/session/main/core/workspaces/workspace-factory.ts) invokes the [lifecycle script coordinator](../../electron/session/main/core/terminals/lifecycle-script-coordinator.ts).

## `.gugu.json`

`.gugu.json` stores optional shareable project settings. Supported runtime keys:

- `preservePatterns`
- `scripts.setup`
- `scripts.run`
- `scripts.teardown`
- `shellSetup`

The [project settings schema](../../src/session/shared/core/project-settings/project-settings.ts)
separates these shareable keys from base settings such as `defaultBranch`,
`baseRemote`, `pushRemote`, `githubAccountId` and `tmux`.

## Rules

- do not hardcode worktree paths; use service helpers
- use lifecycle config for repo-specific bootstrap and teardown behavior
- `shellSetup` runs inside each PTY before the interactive shell starts
- tmux wrapping has an app level default but is also project-configurable in Project Settings and affects PTY lifecycle behavior.
- `preservePatterns` never copies tracked files or `.gugu.json`
