import { expect, it } from 'vitest'
import { guguMcpTools } from '../../../../apps/desktop/electron/acp-engine-utils'
import { GUGU_LISTED_TOOLS } from '../../../../apps/desktop/electron/mcp/gugu-catalog-tools'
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
  const catalogOnly = tools.map((tool) => tool.name)
    .filter((name) => !GUGU_LISTED_TOOLS.has(name) && !name.startsWith('catalog_'))
  expect(catalogOnly).toContain('expert_list')
  const missing = [...new Set(catalogOnly.map(family))].filter((prefix) => !description.includes(`${prefix}_`))
  expect(missing).toEqual([])
  expect(description.length).toBeLessThanOrEqual(CLAUDE_CODE_MCP_TOOL_DESCRIPTION_BUDGET)
})
