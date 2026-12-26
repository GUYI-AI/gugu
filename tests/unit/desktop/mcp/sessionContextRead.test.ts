import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { expect, it } from 'vitest'
import { GuguMcpHost } from '../../../../apps/desktop/electron/gugu-mcp-host'

it('a session context that cannot be read: the hook is answered 500, and a harness without the hook opens with none', async () => {
  const host = new GuguMcpHost<null>(() => new McpServer({ name: 'fixture', version: '1' }), () => ({ ownerId: 'owner', subjectId: 'agent', toolScope: 'gugu' }),
    undefined, undefined, async () => { throw new Error('users failed: HTTP 500') })
  try {
    await host.start()
    const grant = await host.grant('session', null)
    const hook = await fetch(`${grant.url}/session-context`, { headers: { Authorization: `Bearer ${grant.capability}` } })
    expect(hook.status).toBe(500)
    await expect(host.sessionContextAt(grant.url)).resolves.toBe('')
    await expect(host.sessionContextAt('http://127.0.0.1:1/other')).rejects.toThrow('no live Gugu MCP grant')
  } finally { await host.dispose() }
})
