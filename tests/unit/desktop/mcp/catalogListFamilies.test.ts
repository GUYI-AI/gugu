import { afterEach, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { createDesktopGuguMcpHost, guguListedTools, guguMcpTools, LISTING_CONTEXT } from '../../../../apps/desktop/electron/acp-engine-utils'
import { registerGuguCatalogTools, type CatalogTool } from '../../../../apps/desktop/electron/mcp/gugu-catalog-tools'
import { describeToolFamilies, registerGuguTool } from '../../../../apps/desktop/electron/mcp/register-gugu-tool.mjs'
import { CLAUDE_CODE_MCP_TOOL_DESCRIPTION_BUDGET } from '../../../../apps/desktop/shared/mcp/mcp-tool-description-budget.mjs'

/**
 * catalog_list's description says what the catalog holds, so an agent knows to look there before it looks anywhere else
 * (gugu-dev#2265: agents asked to put on an expert found expert_list only by listing the whole catalog first, because the
 * description named topics, groups and schedules but not experts). The families it names are the server's own: every tool
 * registered but not listed natively belongs to a family the description names, whatever is added later.
 */
const family = (name: string) => name.split('_')[0]

it('names every family of the tools only the catalog holds, within the description budget', async () => {
  const tools = await guguMcpTools()
  const description = tools.find((tool) => tool.name === 'catalog_list')!.description!
  const listed = guguListedTools(LISTING_CONTEXT)
  const catalogOnly = tools.map((tool) => tool.name).filter((name) => !listed.has(name))
  expect(catalogOnly).toContain('expert_list')
  // The families as the description writes them: {activity,app,…}_*.
  const named = description.match(/\{([a-z,]+)\}_\*/)?.[1].split(',') ?? []
  expect(named).toEqual([...new Set(catalogOnly.map(family))].sort())
  expect(description.length).toBeLessThanOrEqual(CLAUDE_CODE_MCP_TOOL_DESCRIPTION_BUDGET)
})

type Row = { call?: string; family?: string; tools?: number; about?: string; skill?: string; native?: boolean }
type Page = { total: number; rows: string | null; next: string | null; items: Row[] }
const closing: Array<() => Promise<unknown>> = []
afterEach(async () => { for (const close of closing.splice(0).reverse()) await close() })
async function listOf(server: McpServer) {
  const client = new Client({ name: 'catalog', version: '1' })
  closing.push(() => client.close())
  const [near, far] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(far), client.connect(near)])
  return async (args: { name?: string; rows?: string } = {}) =>
    JSON.parse(((await client.callTool({ name: 'catalog_list', arguments: args })).content as { text: string }[])[0]!.text) as Page
}

/** A whole server as a session gets it, over HTTP. */
async function real() {
  const host = createDesktopGuguMcpHost()
  closing.push(() => host.dispose())
  await host.start()
  const grant = await host.grant('catalog-families', { ...LISTING_CONTEXT, expectedOwnerUserId: 'owner', subjectId: 'agent' })
  const client = new Client({ name: 'catalog', version: '1' })
  closing.push(() => client.close())
  await client.connect(new StreamableHTTPClientTransport(new URL(grant.url), { requestInit: { headers: { Authorization: `Bearer ${grant.capability}` } } }))
  return async (args: { name?: string; rows?: string } = {}) => {
    const result = await client.callTool({ name: 'catalog_list', arguments: args })
    expect(result.isError, JSON.stringify(result.content)).not.toBe(true)
    return JSON.parse((result.content as { text: string }[])[0]!.text) as Page
  }
}
const nameOf = (row: Row) => row.call!.split('(')[0]!

it('a family of 咕咕\'s own tools is one row with words for it, and gives exactly its tools by name', async () => {
  const list = await real()
  const whole = await list()
  expect(whole).toMatchObject({ total: whole.items.length, next: null })
  const families = whole.items.filter((row) => row.family)
  expect(families.map((row) => row.family)).toEqual(expect.arrayContaining(['group_', 'session_', 'expert_']))
  // A family said nowhere is red here: describeToolFamilies beside its registration.
  expect(families.filter((row) => !row.about).map((row) => row.family)).toEqual([])
  const reached = new Set(whole.items.filter((row) => row.call).map(nameOf))
  for (const { family: name, tools } of families) {
    const own = await list({ name })
    expect(own, name).toMatchObject({ total: tools, next: null })
    expect(own.items.every((row) => nameOf(row).startsWith(name!) && row.about && !row.native), name).toBe(true)
    for (const row of own.items) reached.add(nameOf(row))
  }
  // Nothing is lost: the rows and the families' rows are every tool the session does not list itself.
  const listed = guguListedTools(LISTING_CONTEXT)
  expect([...reached].sort()).toEqual((await guguMcpTools()).map((tool) => tool.name).filter((name) => !listed.has(name)).sort())
})

describe('the rows', () => {
  const tool = (server: McpServer, name: string, description: string) => server.registerTool(name, { description, inputSchema: z.object({ id: z.string() }) }, () => ({ content: [] }))
  const appTool = (name: string, more: Partial<CatalogTool> = {}): CatalogTool => ({ name, description: `${name} reads a group.`, inputSchema: { type: 'object' }, run: async () => ({ content: [] }), ...more })
  function catalog() {
    const server = new McpServer({ name: 'catalog', version: '1' })
    describeToolFamilies(server, { group: 'Groups.' })
    for (const name of ['group_one', 'group_two', 'group_three']) tool(server, name, `${name}. More.`)
    tool(server, 'html_preview', 'Draws a page of a group.')
    for (const name of ['new_one', 'new_two']) tool(server, name, 'New.')
    registerGuguCatalogTools(server, async () => [appTool('notes__read'), appTool('notes__write'), appTool('notes__native', { listed: false })], undefined,
      () => [{ name: 'notes', extensionId: 'notes', description: 'How to take notes.', dir: '/apps/notes' } as never])
    return listOf(server)
  }

  it('the Apps\' come first, each its own row; then a row a family, and a family of one as its tool', async () => {
    const { total, items } = await (await catalog())()
    expect(total).toBe(6)
    expect(items.map((row) => row.skill ?? row.family ?? nameOf(row))).toEqual(['notes', 'notes__read', 'notes__write', 'group_', 'html_preview', 'new_'])
    expect(items[3]).toEqual({ family: 'group_', tools: 3, about: 'Groups.' })
    // No words said for it: the row has none, and the test of the real server above is red.
    expect(items[5]).toEqual({ family: 'new_', tools: 2 })
  })

  it('pages by the rows it shows, and a family by its tools', async () => {
    const list = await catalog()
    const first = await list({ rows: '4' })
    expect(first).toMatchObject({ total: 6, rows: '1-4', next: '5-6' })
    expect((await list({ rows: first.next! })).items).toHaveLength(2)
    expect(await list({ name: 'group_', rows: '2' })).toMatchObject({ total: 3, rows: '1-2', next: '3-3' })
  })

  it('on a tie, a tool found by its name or keywords comes before one that only says the words; an App\'s skill stays first', async () => {
    const server = new McpServer({ name: 'catalog', version: '1' })
    tool(server, 'html_preview', 'Draw a page.')
    tool(server, 'chart_draw', 'Charts.')
    registerGuguTool(server, { name: 'canvas', description: 'A surface.', schema: z.object({}), keywords: 'draw 画图' },
      async () => ({ content: [] }), async (work) => work)
    registerGuguCatalogTools(server, async () => [], undefined,
      () => [{ name: 'sketch', extensionId: 'sketch', description: 'How to draw.', dir: '/apps/sketch' } as never])
    const list = await listOf(server)
    expect((await list({ name: 'draw' })).items.map((row) => row.skill ?? nameOf(row))).toEqual(['sketch', 'chart_draw', 'canvas', 'html_preview'])
    const [found] = (await list({ name: '画图' })).items
    expect(found).toEqual({ call: 'canvas()', about: 'A surface.' })
  })

  it('words still search everything, an exact name still gives the definition', async () => {
    const list = await catalog()
    expect((await list({ name: 'group' })).items.map(nameOf)).toEqual(['group_one', 'group_two', 'group_three', 'html_preview', 'notes__read', 'notes__write', 'notes__native'])
    expect(await list({ name: 'group_one' })).toMatchObject({ name: 'group_one', description: 'group_one. More.' })
  })
})

it('finds the existing js entry by task and shows the first step in the short catalog row', async () => {
  const list = await real()
  const description = (await guguMcpTools()).find(tool => tool.name === 'js')!.description!
  expect(description.length).toBeLessThanOrEqual(200)
  for (const name of ['browser', 'Browser Use', 'browser_use', 'computer', 'Computer Use', 'computer_use', 'cua', 'js', '浏览器', '操作电脑', '桌面应用', '截图']) {
    const result = await list({ name })
    const row = result.items[0]
    expect(result.items.filter(item => item.call?.startsWith('js(')), name).toEqual([row])
    expect(row, name).toMatchObject({ native: true, about: expect.stringContaining('await cua.getState()') })
    expect(row!.about).toContain('Browser Use')
    expect(row!.about).toContain('Computer Use')
    expect(row!.about).not.toContain('操作电脑')
  }
  expect((await list()).items.some(row => row.call?.startsWith('js('))).toBe(false)
})
