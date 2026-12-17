# Choosing a workspace for an agent task

Gugu is the intelligent workspace for teams and digital employees. To compare tools, start with what a teammate needs to open, change or reuse after the agent finishes.

## One example, three starting points

Imagine a release review. A developer checks a change, a teammate edits the release notes and a reviewer confirms that the download link works. Choose the part of that process you want to improve first.

| What should the next person receive? | Starting point | What to try |
| --- | --- | --- |
| A shared checklist with the discussion beside it | [Gugu](https://gugu.nextmind.space/en/) | In one group, ask Claude Code to draft release notes and Codex to check the claims against the change list. Approve the result from your phone. The team can open the reviewed file in the group folder. |
| A development session with its terminal, files and browser | [OpenHands Agent Canvas](https://github.com/OpenHands/OpenHands/blob/main/docs/architecture.md) | Follow a coding agent’s work through the conversation, inspect its workspace and review what changed. |
| A repeatable process for turning source material into a draft | [Dify](https://github.com/langgenius/dify#automate-tasks-with-workflows) | Build a workflow that takes release inputs, prepares a draft and pauses for human review. |

These examples compare documented workflows. The same team can use different tools at different stages of a release.

## What does Gugu coordinate?

| Decision | Example | Reference |
| --- | --- | --- |
| Where the work runs | Pick the computer containing the project directory. | [Selecting a machine](https://gugu.nextmind.space/help/en/quickstart/where-it-runs/) |
| Which agent handles the request | Choose an agent and model for a task. Record the choice if you want to repeat the exercise. | [Creating a task](https://gugu.nextmind.space/help/en/quickstart/new-agent/) |
| Where teammates meet | Bring colleagues and their digital employees into a group. Use a topic for a particular decision. | [Groups and topics](design/concepts.md) |
| Where the result lives | Open the edited release notes in the group folder beside the discussion. | [Working with files](../README.md#key-features) |
