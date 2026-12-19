# Gugu community development

## Source boundaries

- This monorepo owns desktop/mobile clients, the headless server, common session runtime, memory and task orchestration.
- Identity, messaging, sync, device RPC and permissions belong to the community gugu-supabase repository. Test the installed foundation rather than reading old private migration history.
- Official hosting, model gateway and payment implementations are maintained privately. Public callers and protocols remain here; community operation must not require them.
- Internal developer plugins, official release infrastructure and private runner operations are maintained outside this repository. They are optional for contributors.

## Working rules

Product specifications are maintained privately by the maintainers; when a change alters user-facing behavior, describe the intended behavior in the PR.

Do not replace authorization failures with successful empty responses.

Use the Node version in .node-version and the pnpm version in package.json. Follow CONTRIBUTING.md for installation and validation. Keep credentials and personal environment files outside Git.

Use a dedicated branch/worktree for substantive work. Confirm Git identity before committing; do not add Co-Authored-By trailers or tool signatures (such as "Generated with ..."); a PR body may open with the agent stamp line returned by the GitHub App's pr_stamp. Report actual validation and remaining limits.

Community development uses a dedicated user-owned Supabase project and the user's own model/CLI. Never test against official production services. Test app instances must explicitly set both GUGU_HOME and GUGU_USER_DATA_DIR to isolated paths. Preserve other running apps and sessions.

Maintain existing UI typography, colors and layout when fixing behavior. Renderer view models belong in apps/desktop, not packages/core. Public API permissions remain explicit; new backend functions start closed until a migration grants the intended role.

Permission to edit or test does not authorize merging, releases or production deployment.

## Reading and changing the code

1. The group is the project. Start with [Groups, sessions and files](docs/design/concepts.md) to learn what each concept means and where its data lives.
2. Read the [client state model](docs/design/client-state-model.md). Give each fact one source of truth and one path to the screen.
3. Do not maintain backward compatibility with older clients or servers. When fixing a bug, find and remove its cause. Do not add a fallback branch.
4. Before changing how an agent pauses for a human answer, read [the Ask contract and its exceptions](apps/desktop/electron/session/main/core/asks/index.ts). Check which sources use the session timeline and which confirmations have their own flow.

For a desktop UI change, start in [apps/desktop/src](apps/desktop/src/). The [repository map](docs/repository-map.md) connects components to tests and the [contribution guide](CONTRIBUTING.md) covers pull requests to `dev`.
