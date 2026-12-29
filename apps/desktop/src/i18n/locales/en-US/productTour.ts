export default {
  "stepProgress": "{{current}} / {{total}}",
  "stepAria": "Step {{current}} of {{total}}",
  "previous": "Back",
  "next": "Next",
  "done": "Done",
  "retry": "Retry",
  "interface": {
    "chapter": "Get to know the interface",
    "interfaceChats": {
      "title": "Groups and chats are on the left",
      "body": "Click one to open it. A red number means something needs your attention."
    },
    "interfaceResize": {
      "title": "Drag this edge to resize",
      "body": "Drag the edge left or right to change the sidebar width."
    },
    "interfaceSplit": { "title": "Drag your agent to split the view", "body": "Drag {{name}} to the right edge, then release to open it beside the group." },
    "interfaceAvatar": {
      "title": "More under your avatar",
      "body": "Open your avatar menu at the bottom left for Contacts, Market, Gugu Assistant, and Settings."
    }
  },
  "create": {
    "installing": "{{name}} is installing. Send will turn on when it’s ready.",
    "sendingTitle": "Creating your agent",
    "sendingBody": "It will appear on the left and start working.",
    "failedTitle": "Could not create the agent",
    "waitingForHost": "Waiting for {{device}} to connect",
    "retryWhenConnected": "Retry when it reconnects.",
    "waitForConfirmation": "Creation will continue when it reconnects. No need to send again.",
    "failedReason": "Could not create the agent: {{noticeTitle}}",
    "installingOnDevice": "Installing {{name}} on {{device}}. Creation will continue when it’s ready."
  },
  "firstAgent": {
    "offline": {"title": "Waiting for the computer", "body": "The computer is offline. It will pick up automatically when the computer is on and {{brand}} is open."},
    "task": {"title": "Send to create your agent", "body": "We wrote the first task for you. Pick a folder above and send. This creates an agent that will work on the task."},
    "working": {"title": "Your agent is working", "body": "This is the agent you just created. It’s working on your request and will reply in the group."},
    "result": {"title": "The result is here", "body": "The result is in this reply. Mention @ {{name}} in the group to give it something else to do.", "fileBody": "Open {{file}} in this reply. Mention @ {{name}} in the group to give it something else to do."},
    "failure": {"title": "The task didn’t finish", "body": "The reason is below the card. Once it’s resolved, mention @ {{name}} in the group to continue."}
  },
  "group": {
    "endGuide": "End guide",
    "build": {
      "menu": {
        "title": "Start a group",
        "body": "Click +, then choose New group chat."
      },
      "name": {
        "title": "Name the group",
        "body": "Name it after the work. You can change it anytime. When you’ve named it, click Next."
      },
      "members": {
        "title": "Add members",
        "body": "Select agents or contacts, then click Create group chat. You can create it without selecting anyone."
      }
    },
    "inside": {
      "agent": {
        "title": "Create an agent in the group",
        "body": "Click Create agent. It joins as a member, and anyone can @ it to give it work."
      },
      "details": {
        "title": "Click the group name for details",
        "body": "Click the group name at the top, then Details. If the group name is on a tab, right-click the tab to open its card."
      },
      "task": {
        "title": "Choose a folder and send a task",
        "body": "Read through this folder and write a guide explaining what is in it and what each part does. Save it as README.md."
      }
    },
    "doneTitle": "Group tour complete",
    "doneBody": "To see it again: Settings → Help & tour.",
    "addMembers": "Add members"
  },
  "help": {
    "label": "Help & tour",
    "resume": "Continue the tour {{current}} / {{total}}",
    "restart": "Start the tour over",
    "group": "Group tour"
  }
}
