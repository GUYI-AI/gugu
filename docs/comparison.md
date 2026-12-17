# Choosing a workspace for an agent task

Gugu is the intelligent workspace for teams and digital employees. To compare tools, start with what a teammate needs to open, change or reuse after the agent finishes.

## One example, three starting points

Imagine a release review. A developer checks a change, a teammate edits the release notes and a reviewer confirms that the download link works. Choose the part of that process you want to improve first.

| What should the next person receive? | Starting point | What to try |
| --- | --- | --- |
| A shared checklist with the discussion beside it | [Gugu](https://gugu.nextmind.space/en/) | Open a group file beside the conversation. Ask a digital employee to add the link check and have a teammate review the edited file. |
| A development session with its terminal, files and browser | [OpenHands Agent Canvas](https://github.com/OpenHands/OpenHands/blob/main/docs/architecture.md) | Follow a coding agent’s work through the conversation, inspect its workspace and review what changed. |
| A repeatable process for turning source material into a draft | [Dify](https://github.com/langgenius/dify#automate-tasks-with-workflows) | Build a workflow that takes release inputs, prepares a draft and pauses for human review. |

These examples compare documented workflows. The same team can use different tools at different stages of a release.

## What does Gugu coordinate?

| Decision | Example | Reference |
| --- | --- | --- |
| Where the work runs | Pick the computer containing the project directory. | [Selecting a machine](https://gugu.nextmind.space/help/en/quickstart/where-it-runs/) |
| Which agent handles the request | Choose an agent and model for a task. Record the choice if you want to repeat the exercise. | [Creating a task](https://gugu.nextmind.space/help/en/quickstart/new-agent/) |
| Where teammates meet | Bring colleagues and their digital employees into a group. Use a topic for a particular decision. | [Groups and topics](design/concepts.md) |
| Where the result lives | Keep the release checklist in the group folder and review the edited document in place. | [Working with files](../README.md#key-features) |

## A small comparison you can run

Give each tool the same two lines, “Check the version number” and “Publish the release notes.” Ask for a download link check immediately before publication. Keep the model and input consistent where possible.

Record which artifact the next person opens, how they verify the order of the three steps and what they would repeat for the next release. For more examples, see [Gugu’s product comparison](https://gugu.nextmind.space/help/en/comparison/overview/).
