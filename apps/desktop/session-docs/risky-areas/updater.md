# Updates and packaging

First identify what is updating. A desktop package, a managed headless server
and a session's agent CLI have different owners.

## Desktop application

- [electron-builder.cjs](../../../../electron-builder.cjs) selects the package identity and channel.
  Use the root [package scripts](../../../../package.json) for builds and native dependency rebuilds.
- [updateFeeds.ts](../../electron/updateFeeds.ts) reads the same [feed definitions](../../electron/updateFeeds.json)
  used for packaging. Keep the target platform and release channel consistent.
- [update-check.ts](../../electron/update-check.ts) schedules checks and handles manual requests.
  [update-flow.ts](../../electron/update-flow.ts) checks that the feed still offers
  the staged package before installation. A completed download alone is insufficient.
- Check the platform-specific path when changing installation behavior, including
  [macOS disk images](../../electron/macDmgUpdater.ts).

## Other update paths

[server-updater.ts](../../electron/server/server-updater.ts) handles managed
server installations. [Agent updates](../../electron/session/main/core/dependencies/agent-update-service.ts)
handle CLI dependencies. Neither path publishes the desktop app.

The [repository boundaries](../../../../AGENTS.md#source-boundaries) explain
which release infrastructure is maintained separately. A community build
uses its own package identifiers and signing configuration.
