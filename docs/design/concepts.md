# Groups, sessions and files

**The group is the project.** A group has one identity across the account's devices.
Use the same group ID in the UI and the backend. Do not add a separate
project record: the backend's `identity.device_projects` table is frozen,
kept only for released clients that still read it, and is to be dropped.

## Where each decision lives

| Concept | Source of truth |
| --- | --- |
| Group | The [group record and membership](../../packages/core/src/cloud/groupAdmin.ts) determine who belongs to the project. Switching devices keeps the same group. |
| Topic | A topic is a conversation inside a group. Its [source group](../../packages/core/src/shared/types/chat.ts) determines who can see it. Joining the group gives access to its topics. |
| Session | A session is where you work with an agent. Its [stored configuration](../../apps/desktop/electron/session/main/core/sessions/session-birth-group.ts) identifies the group it started in. A private chat with the agent is a small group and uses the same file storage code. |
| Agent | An agent can be a [member of a group](../../apps/desktop/src/session/shared/core/sessions/create-session.ts). Creating one outside a group requires an explicit choice. If the requested group or folder cannot be used, report the error. Never silently create the agent elsewhere. |
| Device | A [device](../../packages/core/src/cloud/devices.ts) is a machine on the account. It can hold the original file. A file sent from it gets a cloud copy unless the device is set not to upload (SSH devices do not by default). The copy is temporary or permanent, as the sender chooses or by the chat's rule. When a temporary copy expires, the original and the shared index entry remain. |
| Folder | A folder is a path on a device. The same path on two devices can refer to different files. The account stores the [binding between group, device and path](../../packages/core/src/cloud/groupMounts.ts). Choose a folder bound to the group when starting an agent there. |

## A folder path and a shared file answer different questions

A folder tells an agent **where to work**. The [shared file index](../guides/apps/data/folder.md)
tells the group **which file** someone shared. Local, SSH and tunnel sessions can keep
the bytes in different places and use the same cloud index. People and agents can
name their own versions of a file.

For example, opening a file on a phone can put a copy in cloud storage.
After that copy expires, you can still open the original on the
[device that holds it](../../apps/desktop/electron/heldFileRecords.ts).
