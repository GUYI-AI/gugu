import { describe, expect, it } from 'vitest'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { registerGuguGroupFolderTools } from '../../../../apps/desktop/electron/mcp/gugu-group-folder-tool'

async function connect(run: (action: unknown) => Promise<unknown>) {
  const server = new McpServer({ name: 'group-folders', version: '1' })
  registerGuguGroupFolderTools(server, async (action) => run(action), (work) => work, async (group) => (group === '42' ? 'chat-42' : group))
  const client = new Client({ name: 'group-folders-test', version: '1' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
  return client
}
const text = (result: unknown) => (result as { content: Array<{ text: string }> }).content[0]!.text

describe('group_folder_* tools: a group\'s folders are the account\'s mounts', () => {
  it('lists only the three group_folder tools', async () => {
    const client = await connect(async () => ({}))
    expect((await client.listTools()).tools.map((tool) => tool.name).sort()).toEqual(['group_folder_add', 'group_folder_list', 'group_folder_remove'])
  })

  it('resolves the group and hands the host a bare device id; the answer names devices typed', async () => {
    const seen: unknown[] = []
    const client = await connect(async (action) => {
      seen.push(action)
      return { group_id: 'chat-42', device_id: 'dev-b', path: '/work/app', changed: true }
    })
    const added = await client.callTool({ name: 'group_folder_add', arguments: { group_id: '42', path: '/work/app', device: 'device:dev-b' } })
    expect(added.isError ?? false).toBe(false)
    expect(seen).toEqual([{ action: 'group_folder_add', group_id: 'chat-42', path: '/work/app', device: 'dev-b' }])
    expect(JSON.parse(text(added))).toEqual({ group_id: 'chat-42', device_id: 'device:dev-b', path: '/work/app', changed: true })
    await client.callTool({ name: 'group_folder_list', arguments: { group_id: 'chat-42' } })
    expect(seen.at(-1)).toEqual({ action: 'group_folder_list', group_id: 'chat-42' })
  })

  it('refuses the retired project arguments and a bare device id', async () => {
    const seen: unknown[] = []
    const client = await connect(async (action) => { seen.push(action); return {} })
    for (const args of [{ project_id: 'project:p1' }, { group_id: 'g', path: '/w', merge_existing: true }, { group_id: 'g', path: '/w', device: 'dev-b' }]) {
      const name = 'project_id' in args ? 'group_folder_list' : 'group_folder_add'
      expect((await client.callTool({ name, arguments: args })).isError, JSON.stringify(args)).toBe(true)
    }
    expect(seen).toEqual([])
  })
})
