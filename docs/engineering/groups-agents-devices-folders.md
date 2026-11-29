# Groups, agents, devices and folders

How the four relate now that a group is the unit of work and projects no longer bind to groups, and where each file
that is sent into a chat is kept. Every statement points at the code that makes it true.

## 1. The model

**A group is just a group.** There is no project bound to it, no "project group" kind with rules of its own, and no
folder mounted on it.

- Anyone may be invited to any group. A member may add their own agents, and the owner seat transfers. The old
  project-group rules (owner-only membership, no support help, no owner transfer) are dropped by the backend migration
  `20261128233000_project_groups_open`. `chat.project_groups` and `group_info_as.is_project_group` stay only because
  released clients still read them.
- A machine no longer publishes projects to the account or binds them to groups. Both ends of a remote connection
  refuse each other below protocol 21 (`packages/core/src/cloud/serverMachineHealth.ts:23`), so a machine that still
  binds projects is told to update rather than half-working.

**An agent sits in the chat it was created in.** A session records the chat it was born in (`birthChatId`), and its
agent joins that chat once, when its identity first lands
(`apps/desktop/electron/sessionpage/emdash-agent-provisioning.ts:274`). It does not join or create a group for a
folder.

- An agent that starts another agent says where the child goes. `session_spawn` requires `chat_id`: a group the owner
  is in, or `not_in_any_chat` (`packages/session-core/src/session-record/contract.ts:609`,
  `apps/desktop/electron/mcp/gugu-session-tool.ts:175-188`). A missing `chat_id` is refused at the tool boundary, not
  defaulted.
- Where a session hangs in the session tree (`session_set_parent`) is separate from which chat it is in. A child may be
  put under a parent that is in no group, and it stays in its own chat.

**An agent works in a directory on a device.** The agent identity carries its device (`device_id`), and its working
directory is in `identity.agent_paths`, readable only by the agent's owner
(`apps/desktop/src/lib/identityReadAdapter.ts:6-7`).

**A group's folders are the directories its agents work in.** Nothing is stored on the group itself. For a chat,
`myAgentDirectories` lists the working directories of my non-archived agents among its members: one entry per device
and path, with the agents working there (`apps/desktop/src/lib/agentDirectories.ts:12-39`). Two consequences:

- Each member sees only their own agents' directories.
- A directory appears in a group because an agent working in it is a member there, and disappears when that agent
  leaves or is archived.

**Starting a task picks a device, then a folder, in one list.** The composer's folder picker lists every device's
folders, each tagged with its device. Folders in use in this chat come first, with my agents' avatars; recently used
ones follow (`apps/desktop/src/session/renderer/features/sessions/task-place-picker.tsx:43-50`). The choice is kept per
chat (`apps/desktop/src/session/renderer/features/sessions/task-places.ts:27-36`) and becomes the new agent's working
directory. The phone's new-task sheet offers the same folders from the same derivation
(`apps/desktop/src/mobile/chat/usePhoneProjectTaskFolder.tsx`).

```mermaid
flowchart LR
  G[Group] -- members --> A[Agent]
  A -- runs on --> D[Device]
  A -- works in --> P["Directory (agent_paths)"]
  G -. "folders = my agents' directories" .-> P
```

## 2. Where a sent file is kept

A file sent into a chat (a message attachment, or a file put in the chat's folder) is either uploaded to cloud storage
or kept on the device it was sent from. That is decided **per device**, by the sending device's own setting. There is
no account-level or group-level switch.

### The rule

`deviceUploads(config, deviceId, connectVia)` (`packages/core/src/shared/fileStorage.ts:47-61`):

- If the device has a choice of its own, stored under `device_file_upload[<device id>]` in the account's `user`
  settings row, that choice applies.
- Otherwise it is decided by how the device is reached:
  - an SSH host keeps files;
  - a desktop or a tunnel host uploads them.
- A malformed value throws instead of falling back to the default.

### Per device type

| Device | Default | How to change it |
| --- | --- | --- |
| This desktop | Upload | Settings → File storage (`apps/desktop/src/components/settings/FileStorageSection.tsx:54-64`) |
| SSH host | Keep on the host | Settings → Devices → that device (`apps/desktop/src/components/settings/DeviceActionsPage.tsx:159-170`) |
| Tunnel host | Upload | Settings → Devices → that device (same control) |
| Phone | Always upload | No control; device settings hide it for phones (`DeviceActionsPage.tsx:152`) |

**When the upload happens.** The sending device decides at send time.

- A device that uploads sends the bytes to object storage through the ordinary uploader.
- A device that keeps files imports a copy into its own device store and publishes only the file's metadata (path,
  sha256, size) with `file_device_publish` (`apps/desktop/electron/projectFilePublication.ts:49-74`).
  - The upload setting is read fresh at each send (`apps/desktop/electron/desktopFileAccess.ts:184-188`), so a change
    applies to the next file.
  - An image that is kept still offers a small preview, so it can be seen while its device is off
    (`projectFilePublication.ts:83-87`).
- A task's input attachment (a file handed to a new agent in its DM) always stays on the sending device, whatever the
  setting (`projectFilePublication.ts:25-28`).

**The phone.** The phone has no device-store publisher. The file platform's `publishFile` is provided only by the
desktop main process (`apps/desktop/electron/session/main/core/extensions/app-files.ts:168`). A phone's file therefore
always takes the ordinary upload path (`apps/desktop/src/session/shared/extensions/app-files-core.ts:1550-1560`).

### Who reads a kept file, and how

All reads go through `openFileBytes` (`packages/core/src/shared/fileResolver.ts:210-233`), in this order:

1. **The same device.** The device that keeps the file reads it from its store.
2. **The same account over SSH.** A desktop of the account that holds the file, connected to the holding host over SSH,
   reads it through that connection. No cloud copy is made, which is why SSH hosts keep files by default.
3. **A temporary transfer.** Anyone else asks the holding device to send the file through a temporary cloud copy:
   - the holder uploads it on request, and the reader downloads it (`packages/core/src/cloud/fileProviders.ts:200-216`);
   - the temporary copy expires after the holder's "temporary copy" retention (`FileStorageSection.tsx:65-69`, shown
     only when this device keeps files).

Uploaded files are read straight from object storage by any member, under the chat's read rules.

### Offline and device loss

- **Holder offline.** A kept file is readable only while its device is online. A read for it fails at once with
  "<device> is offline. This file opens when it is back online." rather than waiting (`fileProviders.ts:214`).
  - Kept images still show their preview.
  - Earlier temporary copies stay readable until they expire.
- **Holder gone.** If the holding device is removed or wiped, its kept files cannot be read again; only expired-preview
  metadata remains.
- **Uploaded files** do not depend on the sender's device at all.
- **Expiry.** A deployment may set an idle-expiry policy for large uploaded files: files over a size that go unopened
  for a period are deleted from the cloud. The storage dashboard shows that policy
  (`apps/desktop/src/lib/fileStorage.ts:35-38`).

## 3. Product decisions implemented here

These are the decisions this change implements, with where each lives:

- **No "group mounts a folder" concept.** The directory chosen when creating an agent is that agent's working
  directory; a group's folders are derived from its agents (`apps/desktop/src/lib/agentDirectories.ts:12-39`). There
  is no mount action and no group-folder table.
- **The owner-only group rule is deleted, not kept as an option.** Backend migration `20261128233000_project_groups_open`.
- **Hard cut.** No compatibility window for machines that still bind projects: protocol floor 21 on both ends
  (`packages/core/src/cloud/serverMachineHealth.ts:23`).
- **Storage is decided by the device, not the group.** SSH hosts keep files by default; desktops and tunnel hosts
  upload; each device can change its own setting in device settings; there is no account-level switch
  (`packages/core/src/shared/fileStorage.ts:47-61`, `DeviceActionsPage.tsx:159-170`, `FileStorageSection.tsx:54-64`).
- **A spawned agent must say where it goes.** `session_spawn` requires `chat_id` or `not_in_any_chat`
  (`apps/desktop/electron/mcp/gugu-session-tool.ts:175-188`).
- **A task card names the device as the device list does.** It shows the same label as Settings → Devices and the
  folder picker (`apps/desktop/src/components/chat/ComposerCardView.tsx`, `useTaskCardPlace`).
