# Frequently asked questions

## How do I try Gugu?

[Choose a download](https://gugu.nextmind.space/en/#downloads) for your computer or phone. On a Mac, open **About This Mac**. Choose **Apple Silicon** for an Apple M-series chip or **Intel** for an Intel processor. The [edition guide](https://gugu.nextmind.space/help/en/setup/editions/) explains how stable and beta updates work.

## Which agents can I use?

When you [create a task](https://gugu.nextmind.space/help/en/quickstart/new-agent/), choose the computer that has your project files. The [default picker](../packages/session-plugins/src/agents/registry.ts) offers 14 engines.

Claude Code, Codex, Antigravity, CodeBuddy, GitHub Copilot, DeepSeek Harness, Hermes Agent, Kilo, Kiro, MiMo Code, OpenCode, Pi, Qwen Code, and ZCode.

Choose an engine from the menu. The [installation guide](https://gugu.nextmind.space/help/en/quickstart/install-agent/) shows how to follow the installation on that machine.

## Can I use an existing Claude or ChatGPT subscription?

Yes. Open **Settings → Models** and select **Claude** or **ChatGPT** to sign in with your existing account. In a new task, select Claude Code for Claude or Codex for ChatGPT, then choose a model from the signed-in account. See [Models and sign-in](https://gugu.nextmind.space/help/en/release-notes/macos/#v0.3.17).

## What can I try in my first task?

In **New Task**, choose a device, folder, engine and model. Send this request.

```text
We're running a Saturday print workshop at 2 PM in Studio A.
There are 16 chairs. Two instructors need one chair each.
Write an invitation in invite.md in this folder. Say how many
guests can attend and remind them to bring an apron.
```

Open `invite.md` in the selected folder. Check for **14 guest spots**, Studio A, the time and the apron reminder.

## What can I do from my phone?

Open the same task on your phone to read the reply, answer a question or approve a step. To start another task, [pick an online computer](https://gugu.nextmind.space/help/en/quickstart/where-it-runs/) and choose a folder on it. Ask the agent to change the venue in the invitation and share the result in the group.

## Can several people work together?

Yes. Invite teammates and their digital employees into a [shared group](design/concepts.md). Ask Claude Code to write the invitation in the group folder and Codex to check the numbers. Everyone in the group can follow the discussion and open the file. A task’s local working folder and the group folder are separate locations.

## Is Gugu free?

See [Gugu pricing](https://gugu.nextmind.space/en/pricing/).

## Which version should I report?

The installed Gugu app identifies the client build. The root [package manifest](../package.json) identifies the development checkout. An agent tool such as Codex or Claude Code also has a version of its own.

When reporting a problem, start with the Gugu version on the affected device. Add the operating system and release channel. For a source build, include the commit. For a Mac release, look up the build in the [macOS release history](https://gugu.nextmind.space/help/en/release-notes/macos/).

## How can I see an edit as it happens?

Open a sample document in the group folder. Drag its tab to the edge of the window so it sits beside the conversation. Ask a digital employee to change one heading. Compare the edited heading with your request in the open document. See the [workspace and file examples](../README.md#key-features).

## Where do I ask a question or report a bug?

Search [GitHub Discussions](https://github.com/GUYI-AI/gugu/discussions). Use [Q&A](https://github.com/GUYI-AI/gugu/discussions/categories/q-a) for help and reproducible problems. Start a bug report with `[Bug]` and a short description of the failed action. Include the version, platform, steps, expected result and observed result. If you tried an earlier answer, link it and say where your result differed.

Use [Ideas](https://github.com/GUYI-AI/gugu/discussions/categories/ideas) to propose a new workflow. Include a task someone else can try and one way to check the outcome.

## Where should a contributor start?

Open [Contributing](../CONTRIBUTING.md) for the branch and checks, then choose the part you want to work on. Start with the [client interface](../apps/desktop/src/), the [session renderer](../apps/desktop/src/session/renderer/), the [phone interface](../apps/desktop/src/mobile/) or the [documentation index](README.md).
