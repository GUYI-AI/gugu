# Gugu repository map

Gugu is the intelligent workspace for teams and digital employees. This repository contains the desktop and mobile clients, the headless entry point and the code that runs agent sessions.

[Download Gugu](https://gugu.nextmind.space/en/#downloads) / [Start a task](https://gugu.nextmind.space/help/en/quickstart/new-agent/) / [Ask for help](https://github.com/GUYI-AI/gugu/discussions/categories/q-a)

## Which version am I looking at?

| Question | Where to look |
| --- | --- |
| Which client am I using? | Record the version shown in the installed Gugu app, the operating system and the release channel. |
| What shipped on a Mac? | Find the version and date in the [macOS release notes](https://gugu.nextmind.space/help/en/release-notes/macos/). |
| Which source am I reading? | Record the branch and commit. The root [package manifest](../package.json) describes the checkout. Its `version` can differ from a published client build. |
| Which coding tool ran the task? | Record the selected agent and its own version separately from the Gugu client. |

## Where does the UI live?

Start in [apps/desktop/src](../apps/desktop/src/). The desktop window and the phone interface share renderer code. Native mobile projects live in [apps/mobile](../apps/mobile/).

```mermaid
flowchart TD
    Repo["Gugu repository"] --> Apps["apps"]
    Repo --> Pkgs["packages"]
    Repo --> Tests["tests"]
    Apps --> Desktop["desktop"]
    Apps --> Mobile["mobile"]
    Desktop --> UI["src"]
    Desktop --> Host["electron"]
    UI --> Components["components"]
    UI --> Sessions["session/renderer"]
    UI --> Phone["mobile"]
    Host --> Service["session/main"]
    Mobile --> Android["android"]
    Mobile --> IOS["ios"]
    Pkgs --> Core["core"]
    Pkgs --> Transcript["session-chat-ui"]
    Pkgs --> Engine["session-core"]
    Pkgs --> Runtime["session-runtime"]
```

Arrows show directory membership. The diagram highlights starting points for common changes.

| If you are changing… | Open this first | Follow the behavior here |
| --- | --- | --- |
| The main window | [main.tsx](../apps/desktop/src/main.tsx) | [App.tsx](../apps/desktop/src/App.tsx) composes the application. Look in [components](../apps/desktop/src/components/) for individual controls. |
| Group conversations | [Group components](../apps/desktop/src/components/groups/) | [Chat components](../apps/desktop/src/components/chat/) and the [group and file model](design/concepts.md) |
| An agent session | [Session workspace](../apps/desktop/src/session/renderer/app/workspace.tsx) | [Renderer guide](../apps/desktop/session-docs/architecture/renderer.md) and [transcript rendering](../packages/session-chat-ui/ARCHITECTURE.md) |
| A phone interaction | [Shared phone UI](../apps/desktop/src/mobile/) | [Android shell](../apps/mobile/README.md) or [iOS shell](../apps/mobile/README-ios.md) for platform behavior |
| A session action crossing into Electron | [Typed calls from the renderer](../apps/desktop/src/session/renderer/lib/ipc.ts) | [Preload bridge](../apps/desktop/electron/preload.ts) and [session router](../apps/desktop/electron/session/main/rpc.ts) |
| Agent execution | [Session core](../packages/session-core/src/) | [Session runtime](../packages/session-runtime/src/) and [shared device code](../packages/core/src/device/) |
| Startup | [Desktop window](../apps/desktop/electron/window-entry.ts) or [headless server](../apps/desktop/electron/server-entry.ts) | Both enter [the main process](../apps/desktop/electron/main.ts). See the [boot sequence](../apps/desktop/session-docs/architecture/overview.md). |

For example, when a task starts on a different computer than expected, check the selected device in the session workspace, follow the call through the bridge, then compare the device in the resulting session. The [client state model](design/client-state-model.md) explains which layer owns each decision.

## How do I contribute?

1. Search [Discussions](https://github.com/GUYI-AI/gugu/discussions). For a reproducible problem, use [Q&A](https://github.com/GUYI-AI/gugu/discussions/categories/q-a) and include the steps, expected result and actual result. For a proposed change, use [Ideas](https://github.com/GUYI-AI/gugu/discussions/categories/ideas) and describe one task it would improve.
2. Fork the project and branch from the latest `dev`. Use the Node.js version in [.node-version](../.node-version) and the pnpm version in [package.json](../package.json). Follow [Contributing](../CONTRIBUTING.md) for installation and checks.
3. Put a focused example near related [unit tests](../tests/unit/) or [end-to-end tests](../tests/e2e/). Record how the original behavior differs from the changed behavior.
4. Open a pull request against `dev`. Follow the [pull request template](../.github/pull_request_template.md) and include a short verification procedure a reviewer can repeat.

For a documentation change, start with the [documentation index](README.md). For a new Gugu App, use the [App authoring guide](guides/writing-a-tab-extension.md).
