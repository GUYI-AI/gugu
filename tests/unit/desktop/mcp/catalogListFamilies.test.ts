import { expect, it } from 'vitest'
import { guguListedTools, guguMcpTools, LISTING_CONTEXT } from '../../../../apps/desktop/electron/acp-engine-utils'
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
