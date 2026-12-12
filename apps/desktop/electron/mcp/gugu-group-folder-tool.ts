import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import type { GuguMcpRequestTracker } from '../gugu-mcp-host'
import { registerSessionpageTools, type SessionDispatcher, type SessionpageToolDef } from './sessionpage-tool-registrar'

// A group's folders are mounts on the account: (device, path, group). The host answers them with one RPC each
// (groupMounts.ts); nothing is kept on a device. A private chat is a group with the same code: it mounts folders too, and
// the server's membership check (chat.may_mount) is the only gate. The host calls as the owner, so it is the owner who
// must be in the chat, not the agent, and no admin role is asked.
const group_id = z.string().min(1).describe('A group or private chat your owner is in: its ID or number (group_list, message_conversations).')
const path = z.string().min(1).describe('An absolute folder path on that device.')
const device = z.string().min(1).describe('device:<id> from session_devices, one of your devices; omit for this machine.').optional()

export const GROUP_FOLDER_TOOLS: readonly SessionpageToolDef[] = [
  { name: 'group_folder_list', action: 'group_folder_list', description: 'Your folders mounted on a group or private chat (device and path), and how many folders each member mounted there.', schema: z.object({ group_id }).strict() },
  { name: 'group_folder_add', action: 'group_folder_add', description: 'Mount a folder of one of your devices on a group or private chat your owner is in; agents started in it work in its folders (session_spawn cwd). The same folder may be mounted on any number of groups.', schema: z.object({ group_id, path, device }).strict() },
  { name: 'group_folder_remove', action: 'group_folder_remove', description: 'Unmount one of your folders from a group or private chat. Its files and sessions stay.', schema: z.object({ group_id, path, device }).strict() },
]

export function registerGuguGroupFolderTools(server: McpServer, run: SessionDispatcher | undefined, track: GuguMcpRequestTracker, resolveChat: (chat: string) => Promise<string>): void {
  const dispatch: SessionDispatcher | undefined = run ? async (action, signal) => {
    const { group_id, ...fields } = action as { group_id: string; action: string }
    return run({ ...fields, group_id: await resolveChat(group_id) }, signal)
  } : undefined
  registerSessionpageTools(server, GROUP_FOLDER_TOOLS, dispatch, (tool) => `${tool} is unavailable for this grant`, track)
}
