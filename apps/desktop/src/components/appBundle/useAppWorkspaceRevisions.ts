import { useEffect, useRef } from 'react'
import { isDeviceOnline } from '@gugu/core/shared/enums/deviceModels'
import { fetchInChunks } from '@gugu/core/shared/inChunks'
import { readDeviceRevision, readRenamedMembers, readWorkspaceChanges } from '../../lib/account/accountEvents'
import { subscribeRosterChanges } from '../../lib/rosterChanges'
import { rendererLogger } from '../../lib/log'
import { refreshFolderFiles } from '../../lib/attachmentState'
import { chatDb } from '../../lib/supabase'
import { platform } from '../../platform'
import { useChatStore } from '../../store/chatContext'
import { useDevicesStore } from '../../store/devicesContext'
import type { Device } from '@gugu/core/shared/types/chat'
import { rpc } from '../../session/renderer/lib/ipc'
import { fetchInstalledApps } from '../../session/renderer/features/apps/installed-apps'
import { HERE_HOST } from '../appSlot/hereHost'
import { openFileIds, updateFileNames } from '../../session/renderer/features/chats/chat-tabs/chat-layouts'

const log = rendererLogger('chat/extension-workspace-revisions')

/**
 * App pages drawn for a group hear that the group's files changed (`gugu.files.onChanged`,
 * 真源 §2.4 评审). The account revision bus already carries `workspace_changed` into this
 * window; this passes on WHICH files of which groups it named (#7257), and main reads them and
 * tells the pages bound to them how those files are now. The chat's cards and links showing
 * those files read them again (`refreshFolderFiles`): a card names its file as it is now.
 *
 * A listener on the bus that is already open — ❌ a channel of its own: App traffic stays off
 * the chat realtime quota (原则 9). Main merges App reads independently. Only names of already-open
 * files are awaited here, so an older revision cannot overwrite a later rename in the tab strip.
 */
export function useAppWorkspaceRevisions(): void {
  const { subscribeAccountRevision } = useChatStore('subscribeAccountRevision')
  useEffect(() => {
    // Skipped revisions (a snapshot replaced the replay) name no file or member: every page's files and members are read
    // again.
    const skipped = async () => {
      if (platform.capabilities.agentRuntime) await rpc.extensions.accountRevisionsSkipped()
    }
    const workspace = subscribeAccountRevision('workspace_changed', async (operations) => {
      const changes = readWorkspaceChanges(operations.map((operation) => operation.payload))
      if (changes.length === 0) return
      void refreshFolderFiles(changes.flatMap((change) => change.itemIds))
      if (platform.capabilities.agentRuntime) void rpc.extensions.groupWorkspaceChanged({ changes }).catch((error: unknown) => {
        log.warn({ error: error instanceof Error ? error.message : String(error) }, 'telling App pages their group workspace changed failed')
      })
      const open = openFileIds()
      await Promise.all(changes.map(async ({ chatId, itemIds }) => {
        const ids = itemIds.filter((id) => open.has(id))
        if (ids.length === 0) return
        const files = await fetchInChunks(ids, async (batch) => {
          const { data, error } = await chatDb.from('workspace_items').select('id,filename,content_type').eq('chat_id', chatId).in('id', batch)
          if (error) throw error
          return data
        })
        // No App store on the web: no App names a file there (a fact of the platform, not a list unread).
        updateFileNames(files, HERE_HOST ? (await fetchInstalledApps(HERE_HOST)).manifests : [])
      }))
    }, skipped)
    // 摩擦单 F36: who is in the chat is part of an App page's context; a room's roster cell says who came or left
    // (@@@roster-changes) — main reads the members again only when that moved who is there (`rosterMoved`).
    const members = subscribeRosterChanges((_viewer, changes) => {
      if (!platform.capabilities.agentRuntime) return
      void rpc.extensions.chatMembersChanged({ changes: [...changes] }).catch((error: unknown) => {
        log.warn({ error: error instanceof Error ? error.message : String(error) }, 'telling App pages their chat members changed failed')
      })
    })
    // A name or face is the person's, not a member row's: no chat_members_changed comes for it (`MemberChange.renamed`).
    const renamed = subscribeAccountRevision('agent_changed', (operations) => {
      const renamed = readRenamedMembers(operations.map((operation) => operation.payload))
      if (!platform.capabilities.agentRuntime || renamed.length === 0) return
      void rpc.extensions.chatMembersChanged({ renamed }).catch((error: unknown) => {
        log.warn({ error: error instanceof Error ? error.message : String(error) }, 'telling App pages a member was renamed failed')
      })
    }, () => undefined) // `skipped` (workspace_changed) reads the members too
    // Which folders a group has is the account's mounts: whoever mounted one (a person here, an agent's tool, another
    // device), the same bus says so, and main reads the folders of the chats its pages are drawn in again.
    const mounts = subscribeAccountRevision('device_changed', (operations) => {
      if (!platform.capabilities.agentRuntime) return
      if (!operations.some((operation) => { const key = readDeviceRevision(operation.payload); return key.mounts || key.removed })) return
      void rpc.extensions.groupMountsChanged().catch((error: unknown) => {
        log.warn({ error: error instanceof Error ? error.message : String(error) }, 'telling App pages their group folders changed failed')
      })
    }, () => undefined) // `skipped` (workspace_changed) reads the folders too
    return () => {
      workspace()
      members()
      renamed()
      mounts()
    }
  }, [subscribeAccountRevision])
  // Where a project file is kept is shown with whether that machine is on: the device list's own facts say when one went
  // on or off (not every heartbeat), and the folders on screen read their files again. A group folder in a page's context
  // says the same of its machine, and whether that machine tells this one its changes (`liveChanges`): read again when
  // either moves, as when its mounts do.
  const { devices } = useDevicesStore()
  const facts = useRef<Map<string, string> | null>(null)
  useEffect(() => {
    const now = deviceFolderFacts(devices)
    const before = facts.current
    facts.current = now
    if (!before || !platform.capabilities.agentRuntime) return
    const wentOnOrOff = [...now].some(([id, fact]) => before.has(id) && before.get(id)![0] !== fact[0])
    if (wentOnOrOff) void rpc.extensions.devicesOnlineChanged().catch((error: unknown) => {
      log.warn({ error: error instanceof Error ? error.message : String(error) }, 'telling App pages a device went on or off failed')
    })
    if (folderFactsMoved(before, now)) void rpc.extensions.groupMountsChanged().catch((error: unknown) => {
      log.warn({ error: error instanceof Error ? error.message : String(error) }, 'telling App pages their group folders changed failed')
    })
  }, [devices])
}

/** What a group folder in a page's context says of its machine, per machine: on or off, then whether it watches folders for another. */
export function deviceFolderFacts(devices: readonly Device[]): Map<string, string> {
  return new Map(devices.map((device) => [device.device_id, `${isDeviceOnline(device.status) ? 1 : 0}${device.capabilities?.folder_watch === 1 ? 1 : 0}`]))
}

/** Whether a machine already listed says something else of its folders now (one new to the list has none on screen yet). */
export function folderFactsMoved(before: ReadonlyMap<string, string>, now: ReadonlyMap<string, string>): boolean {
  return [...now].some(([id, fact]) => before.has(id) && before.get(id) !== fact)
}
