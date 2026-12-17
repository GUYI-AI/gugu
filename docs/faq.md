# Frequently asked questions

## How do I try Gugu?

[Choose a download](https://gugu.nextmind.space/en/#downloads) for your computer or phone. On a Mac, open **About This Mac**. Choose **Apple Silicon** for an Apple M-series chip or **Intel** for an Intel processor. The [edition guide](https://gugu.nextmind.space/help/en/setup/editions/) explains how stable and beta updates work.

## Which version should I report?

The installed Gugu app identifies the client build. The root [package manifest](../package.json) identifies the development checkout. An agent tool such as Codex or Claude Code also has a version of its own.

When reporting a problem, start with the Gugu version on the affected device. Add the operating system and release channel. For a source build, include the commit. For a Mac release, look up the build in the [macOS release history](https://gugu.nextmind.space/help/en/release-notes/macos/).

## What should I try in my first task?

In **New Task**, select the device, folder, engine and model. Paste this example and send it.

```text
Draft a three-step release checklist.
Include a download link check before publishing the release notes.
```

Check that the reply places the link check before publication. See [Create a new Agent](https://gugu.nextmind.space/help/en/quickstart/new-agent/) for the four choices.

## Which computer will run the task?

Choose the device in the task toolbar. The project picker shows folders on that device. If you start from your phone, check the selected computer and its online status before sending. See [Choose which machine it runs on](https://gugu.nextmind.space/help/en/quickstart/where-it-runs/).

## How can I see an edit as it happens?

Open a sample document in the group folder. Drag its tab to the edge of the window so it sits beside the conversation. Ask a digital employee to change one heading. Compare the edited heading with your request in the open document. See the [workspace and file examples](../README.md#key-features).

## Where do I ask a question or report a bug?

Search [GitHub Discussions](https://github.com/GUYI-AI/gugu/discussions). Use [Q&A](https://github.com/GUYI-AI/gugu/discussions/categories/q-a) for help and reproducible problems. Start a bug report with `[Bug]` and a short description of the failed action. Include the version, platform, steps, expected result and observed result. If you tried an earlier answer, link it and say where your result differed.

Use [Ideas](https://github.com/GUYI-AI/gugu/discussions/categories/ideas) to propose a new workflow. Include a task someone else can try and one way to check the outcome.

## Where should a contributor start?

Open [Contributing](../CONTRIBUTING.md) for the branch and checks, then choose the part you want to work on. Start with the [client interface](../apps/desktop/src/), the [session renderer](../apps/desktop/src/session/renderer/), the [phone interface](../apps/desktop/src/mobile/) or the [documentation index](README.md).
