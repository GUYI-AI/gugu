# Groups, agents, devices and folders

How the four relate now that a group is the unit of work, and where a file sent into a chat is kept. Each statement
points at the code that makes it true.

## 1. The model

**A group is just a group.** No project is bound to it and no folder is mounted on it.

- Anyone may be invited to any group, a member may add their own agents, and the owner seat transfers. The old
  project-group rules are dropped by the backend migration `20261128233000_project_groups_open`;
  `chat.project_groups` and `group_info_as.is_project_group` stay only because released clients read them.
- A machine no longer publishes projects or binds them to groups. Both ends refuse a peer below protocol 21
  (`MIN_CLIENT_PROTOCOL` and `MIN_SERVER_PROTOCOL`, `packages/core/src/cloud/serverMachineHealth.ts:101,105`), so a
  machine that still binds projects is told to update.

**An agent sits in the chat it was created in.** The session row keeps that chat (`birthChatId`, with
`birthJoinAnnounced` for an App's agent; `birthGroupConfig` in `apps/desktop/src/session/shared/core/sessions/create-session.ts`).
The agent joins it once, when its identity is first minted (`joinBirthGroup`,
`apps/desktop/electron/sessionpage/emdash-agent-provisioning.ts:1120`). Because the row keeps it, a restart before
that mint still joins.

- `session_spawn` requires `chat_id`: a group the owner is in, or `not_in_any_chat`
  (`apps/desktop/electron/mcp/gugu-session-tool.ts:175-188`). A missing `chat_id` is refused, not defaulted.
- Where a session hangs in the session tree (`session_set_parent`) is separate from which chat it is in.

**An agent works in a directory on a device.** The identity carries its `device_id`; its working directory is in
`identity.agent_paths` (`apps/desktop/src/lib/identityReadAdapter.ts:6-7`), whose row policy lets only the agent's owner
read it (gugu-supabase migration `20261128140000_agent_paths_owner_only`, policy `agent_paths_owner`).

**A group's folders are the directories its agents work in.** Nothing is stored on the group. For a chat,
`myAgentDirectories` lists the directories of my non-archived agents among its members, one per device and path
(`apps/desktop/src/lib/agentDirectories.ts:12-39`). Each member sees only their own agents' directories; a directory
leaves the group when its last agent there leaves or is archived.

**Starting a task picks a device, then a folder, in one list.** Folders in use in this chat come first with my agents'
avatars, recent ones follow (`apps/desktop/src/session/renderer/features/sessions/task-place-picker.tsx`). A folder none
of my sessions runs in yet is not the default; with no folder the task runs in the chosen device's task workspace
(`chatPlaces`, `task-places.ts`). The choice per chat is held in memory only (`chosenPlaces`, `task-places.ts:28`) and
is gone after a reload. The phone offers the same folders, optional there too
(`apps/desktop/src/mobile/chat/usePhoneProjectTaskFolder.tsx`).

```mermaid
flowchart LR
  G[Group] -- members --> A[Agent]
  A -- runs on --> D[Device]
  A -- works in --> P["Directory (agent_paths)"]
  G -. "folders = my agents' directories" .-> P
```

## 2. Where a sent file is kept

A file sent into a chat is either uploaded or kept on the device it was sent from, decided by the sending device's own
setting. There is no account- or group-level switch.

`deviceUploads(config, deviceId, connectVia)` (`packages/core/src/shared/fileStorage.ts:56`): the device's own choice
under `device_file_upload[<device id>]` in the account's `user` settings row; otherwise an SSH host keeps files and a
desktop or tunnel host uploads them. A value that is not a boolean is no choice, so the default applies.

| Device | Default | Where to change it |
| --- | --- | --- |
| This desktop | Upload | Settings → File storage (`apps/desktop/src/components/settings/FileStorageSection.tsx:54`) |
| SSH host | Keep on the host | Settings → Devices → that device (`apps/desktop/src/components/settings/DeviceActionsPage.tsx:165`) |
| Tunnel host | Upload | Same control |
| Phone | Always upload | None; hidden for phones (`DeviceActionsPage.tsx:152`) |

- A device that uploads sends the bytes to object storage through the ordinary uploader.
- A device that keeps files publishes only metadata (path, sha256, size) with `file_device_publish`
  (`apps/desktop/electron/projectFilePublication.ts:70`). The setting is read at each send
  (`apps/desktop/electron/desktopFileAccess.ts:187`). A kept image also offers a preview (`projectFilePublication.ts:83-86`).
- A task's input attachment always stays on the sending device (`projectFilePublication.ts:25-28`).
- The phone has no device-store publisher: `publishFile` exists only in the desktop main process
  (`apps/desktop/electron/session/main/core/extensions/app-files.ts:168`), so a phone's file always uploads
  (`apps/desktop/src/session/shared/extensions/app-files-core.ts:1556`).

### Reading a kept file

`openFileBytes` (`packages/core/src/shared/fileResolver.ts:211`) tries, in order:

1. **The same device**, from its store.
2. **The same account over SSH**: a desktop connected to the holding host reads through that connection, with no cloud
   copy. This is why SSH hosts keep files by default.
3. **A temporary transfer**: anyone else asks the holder to upload a temporary copy and downloads it
   (`packages/core/src/cloud/fileProviders.ts:200-216`). When the file's temporary transfer is off, the read fails with
   `transfer_disabled` (`fileResolver.ts:231`). The copy expires after the holder's temporary retention
   (`FileStorageSection.tsx:65`, shown only when this device keeps files).

A kept file is readable only while its holder is online; otherwise the read fails at once with "<device> is offline.
This file opens when it is back online." (`fileProviders.ts:214`). Uploaded files do not depend on the sender's device.

## 3. Decisions implemented here

- **No "group mounts a folder".** A group's folders are derived from its agents (`agentDirectories.ts`).
- **The owner-only group rule is deleted, not kept as an option** (`20261128233000_project_groups_open`).
- **Hard cut to protocol 21**, no compatibility window (`serverMachineHealth.ts:101,105`).
- **Storage is decided by the device, not the group** (`fileStorage.ts:56`).
- **A spawned agent must say where it goes** (`gugu-session-tool.ts:175-188`).
- **A task card names the device as the device list does** (`apps/desktop/src/components/chat/ComposerCardView.tsx`).
