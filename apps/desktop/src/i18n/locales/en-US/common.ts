import { CN_BUILD } from '@gugu/core/shared/region'

export default {
  "startup": {
    "slogan": "Don't do it yourself. Let AI."
  },
  "staleRead": {
    "failed": "Could not load the latest content. Showing the last loaded version.",
    "retry": "Retry",
    "refreshing": "Refreshing",
    "notLatest": "Not the latest",
    "pullFailed": "Couldn't refresh"
  },
  "menu": {
    "search": "Search",
    "noResults": "No results"
  },
  "agentName": {
    "naming": "Generating name…"
  },
  "actions": {
    "copy": "Copy",
    "copyFailed": "Could not copy"
  },
  "cloudComputer": {
    "reason": {
      "plan_required": CN_BUILD ? 'This account cannot use a cloud computer.' : "Your Gugu requires Plus or above.",
      "membership_expired": CN_BUILD ? 'Cloud resources are paused. You can migrate it to your own computer.' : "Your membership has expired, so its cloud resources are paused. Renew, or migrate it to your own computer.",
      "timeout": "Could not connect within two minutes.",
      "network": "Could not reach the Gugu service. Check your network and try again.",
      "signed_out": "You have been signed out. Sign in again, then retry.",
      "gone": "Your Gugu has been closed.",
      "failed": "Your Gugu encountered an error.",
      "server_install_failed": "Could not install the cloud service. Try again.",
      "server_start_failed": "Could not start the cloud service. Try again.",
      "account_offline": "The cloud account could not come online. Try again.",
      "package_update_pending": "An update is waiting for the current task to finish. Try again later.",
      "home_restore_failed": "Could not restore your earlier data. Try again later.",
      "host_unconfirmed": "Could not confirm the cloud machine's status. Try again later.",
      "assistant_create_failed": "Could not create your assistant. Try again.",
      "assistant_busy": "Your assistant is busy. Try again later.",
      "login_expired": "The cloud sign-in has expired and needs to be authorized again.",
      "device_removed": "The cloud device was removed. Confirm to restore it.",
      "provision_incomplete": "Setup did not finish. Try again.",
      "wake_incomplete": "Preparation did not finish. Try again later.",
      "sleep_incomplete": "The operation did not finish. Try again later.",
      "close_incomplete": "Closing did not finish. Try again.",
      "computer_lost": "The cloud provider reclaimed your Gugu, and its data cannot be recovered."
    }
  },
  "machineNotice": {
    "singleOffline": "{{device}} is offline.",
    "singleUnreachable": "Cannot reach {{device}} right now.",
    "manyOffline": "{{count}} devices offline: {{names}}.",
    "manyUnreachable": "{{count}} devices cannot be reached right now: {{names}}.",
    "moreNames": "{{names}}, and others",
    "cached": "Showing the last available content.",
    "partlyCached": "Showing the last available content where available.",
    "unavailable": "Their {{content}} are temporarily unavailable.",
    "unavailableOne": "Its {{content}} are temporarily unavailable.",
    "retry": "Retry",
    "retryAll": "Retry all",
    "dismiss": "Dismiss machine notice",
    "retryFailed": "Still unable to connect. Try again later.",
    "content": {
      "sessions": "sessions",
      "settings": "settings",
      "automations": "scheduled tasks",
      "actions": "actions",
      "apps": "apps",
      "folders": "folders"
    }
  },
  "connection": {
    "checkDeviceAfterMigration": "Open Gugu and check the network on “{{device}}”. If you just moved your account, sign in there with the same email to continue the original agents.",
    "signInOnDevice": "Sign in to Gugu with the same email on “{{device}}” to continue the original agents.",
    "signInSsh": "“{{device}}” needs you to sign in to SSH again. Choose “Sign-in needed” at the top, and the original agents continue.",
    "online": "Online",
    "connecting": "Connecting",
    "unreachable": "Temporarily unreachable",
    "deviceOffline": "Device offline",
    "lastSeen": "Last online {{time}}",
    "retry": "Reconnect"
  },
  "agentStatus": {
    "running": "Running",
    "parked": "Running in background",
    "needsApproval": "Needs your approval",
    "needsAnswer": "Needs your answer",
    "needsPlanReview": "Needs your plan review",
    "needsAction": "Needs your action",
    "error": "Error",
    "done": "Done",
    "idle": "Idle",
    "online": "Online",
    "offline": "Offline",
    "archived": "Archived",
    "removed": "Removed",
    "pending": "Confirming",
    "starting": "Starting",
    "resuming": "Resuming",
    "none": "Status unavailable"
  },
  "agentShare": {
    "guguNumber": "Gugu ID",
    "close": "Close",
    "dialog": "Share {{name}}",
    "generatePoster": "Create contact poster",
    "inviteLink": "Invite link",
    "numberUnassigned": "Not assigned",
    "copied": "Copied",
    "copyRow": "Copy {{label}}",
    "makePublic": "Make public",
    "makingPublic": "Making public…",
    "makePublicHint": "Make it public to get a Gugu ID and invite link.",
    "makePublicFailed": "Could not make the agent public",
    "makePrivateFailed": "Could not turn off public sharing"
  },
  "dialog": {
    "close": "Close dialog",
    "label": "Dialog"
  },
  "errors": {
    "offline": "Could not connect. Check your network and try again.",
    "renameFailed": "Could not rename it. Try again later.",
    "transferNotConfigured": "File transfers are not configured on this server. Ask the administrator to finish setup.",
    "transferFull": {
      "download": {
        "account": "This account has used up its file download allowance for this month.",
        "group": "This group has used up its file download allowance for this month.",
        "global": "File downloads have reached the service's limit for this month."
      },
      "storage": {
        "account": "This account has used up its file storage allowance, so the file can't be uploaded.",
        "group": "This group's file storage is full, so the file can't be uploaded.",
        "global": "File storage has reached the service's limit, so the file can't be uploaded."
      }
    }
  },
  "link": {
    "down": "Not connected",
    "waiting": "Waiting for the network…",
    "waitingHint": "It loads once connected"
  },
  "relativeTime": {
    "daysAgo": "{{count}} days ago",
    "daysAgo_one": "{{count}} day ago",
    "daysAgo_other": "{{count}} days ago",
    "hoursAgo": "{{count}} hours ago",
    "hoursAgo_one": "{{count}} hour ago",
    "hoursAgo_other": "{{count}} hours ago",
    "justNow": "now",
    "minutesAgo": "{{count}} minutes ago",
    "minutesAgo_one": "{{count}} minute ago",
    "minutesAgo_other": "{{count}} minutes ago"
  },
  "notice": {
    "previous": "Previous notice",
    "next": "Next notice",
    "position": "Notice {{index}} of {{total}}",
    "later": "Later",
    "close": "Close"
  },
  "toast": {
    "dismiss": "Dismiss"
  },
  "tabs": {
    "pending": "{{label}}, {{count}} pending",
    "pending_one": "{{label}}, {{count}} pending",
    "pending_other": "{{label}}, {{count}} pending"
  }
} as const;
