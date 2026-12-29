import { describe, expect, it } from 'vitest'
import {
  GUGU_PLATFORM_BLOCK,
  GUGU_TERMINAL_PLATFORM_BLOCK,
  GUGU_PLATFORM_PROMPT_TOKEN_BUDGET,
  estimatePromptTokens,
  GUGU_OWNER_DM_TRANSPORT,
} from '../../../../apps/desktop/electron/product-platform-prompt'
import { GUGU_APPS_SEARCH_LINE, guguSessionSurfaceBlock } from '../../../../apps/desktop/electron/capability-bundle'
import { z } from 'zod'
import { listRowsSchema, agentStatusFilterSchema } from '../../../../apps/desktop/electron/mcp/list-window.mjs'
import { APP_TOOL_DEFS } from '../../../../apps/desktop/electron/mcp/gugu-app-tool'
import { SESSION_TOOL_DEFS } from '../../../../apps/desktop/electron/mcp/gugu-session-tool'
// @ts-expect-error -- the MCP tool implementation is an untyped ESM module.
import { TOOL_DEFS } from '../../../../apps/desktop/electron/mcp/gugu-im-server.mjs'

describe('GUGU platform prompt budget', () => {
  it('keeps the static platform contract within its paid token budget', () => {
    expect(estimatePromptTokens(GUGU_PLATFORM_BLOCK)).toBeLessThanOrEqual(GUGU_PLATFORM_PROMPT_TOKEN_BUDGET)
    expect(estimatePromptTokens(GUGU_TERMINAL_PLATFORM_BLOCK)).toBeLessThanOrEqual(GUGU_PLATFORM_PROMPT_TOKEN_BUDGET)
  })

  it.each([
    ['panel', GUGU_PLATFORM_BLOCK],
    ['terminal', GUGU_TERMINAL_PLATFORM_BLOCK],
  ])('puts the unchanged inline HTML guidance first in the %s voice section', (_surface, block) => {
    const guidance = '- html-render is a one-off visual inside the message: a short progress table, a comparison, a few numbers, a small chart. Use it whenever it reads faster than text. Anything the reader will keep, reopen or edit is a file, not a render. Answer a trend or a comparison with a chart.'
    const voice = block.match(/<gugu_voice>\n([\s\S]*?)\n<\/gugu_voice>/)?.[1]
    expect(voice?.split('\n')[0]).toBe(guidance)
    expect(block.split(guidance)).toHaveLength(2)
  })

  it('a terminal session differs only in how the owner is answered', () => {
    expect(GUGU_TERMINAL_PLATFORM_BLOCK.replace(/^- Your owner reads this terminal.*$/m, GUGU_OWNER_DM_TRANSPORT)).toBe(GUGU_PLATFORM_BLOCK)
  })
})

// #6192(原在 capabilityBundle.test.ts,被 #6177 删掉):平台块是常量,❌ 不带按家的工具名清单 ——
// 那张清单漏掉哪家,哪家的模型就按裸名去找;按家的形态只在会话自述块里(taskTuiCapabilityLaunchContract 守)。
describe('platform block carries no per-harness tool naming (#6192)', () => {
  it('treats messages as separate events, not turns, and has no silence marker or examples', () => {
    const blocks = [GUGU_PLATFORM_BLOCK, guguSessionSurfaceBlock('acp', 'claude', true)]
    for (const block of blocks) {
      expect(block).not.toMatch(/\bturns?\b|\btrigger/i)
      expect(block).not.toContain('NO_REPLY')
      expect(block).not.toContain('<gugu_examples>')
    }
  })

  it('keeps harness tool-name decoration out of the constant platform block', () => {
    expect(GUGU_PLATFORM_BLOCK).not.toMatch(/mcp__|gugu_<tool>|Pi `|Claude `|Codex `/)
    expect(GUGU_PLATFORM_BLOCK).not.toContain('canonical suffix')
    expect(guguSessionSurfaceBlock('acp', 'claude', true)).toContain('Your harness lists each Gugu tool as')
    const fallback = 'Call the tool exactly as your tool list names it, not by the bare suffix.'
    expect(GUGU_PLATFORM_BLOCK).not.toContain(fallback)
    expect(guguSessionSurfaceBlock('acp', 'amp', true).split(fallback)).toHaveLength(2)
    expect(guguSessionSurfaceBlock('acp', 'amp', false)).not.toContain(fallback)
    // Antigravity reaches every Gugu tool through one proxy tool, on both legs (#4038).
    for (const surface of ['acp', 'tui'] as const) {
      const block = guguSessionSurfaceBlock(surface, 'antigravity', true)
      const server = surface === 'acp' ? 'gugu-mcp' : 'gugu'
      expect(block).toContain(`\`call_mcp_tool\` tool with \`ServerName\` set to \`${server}\` and \`ToolName\` set to the bare tool name`)
      expect(block).not.toContain(fallback)
      expect(guguSessionSurfaceBlock(surface, 'antigravity', false)).not.toContain('call_mcp_tool')
    }
    // The chat leg may carry the leftover `gugu` of a conversation opened before the rename: say which one to use.
    expect(guguSessionSurfaceBlock('acp', 'antigravity', true)).toContain('if a call on `gugu` fails, repeat it on `gugu-mcp`')
    // A conversation of the legacy server has its tools on `gugu`, beside an empty `gugu-mcp` another session wrote.
    expect(guguSessionSurfaceBlock('acp', 'antigravity', true))
      .toContain('When `gugu-mcp` is not listed or lists no tools, use `gugu`')
    expect(guguSessionSurfaceBlock('tui', 'antigravity', true)).not.toContain('gugu-mcp')
  })
})

/**
 * #6634 问题 15 One owner per sentence across everything a session-page agent reads every turn: the platform block, its session
 * surface block and the tool descriptions. A tool's own usage lives in its description; the prompt keeps only which tool to
 * reach for. Each phrase below was said twice before (W-21 metric 1, eight candidates); now exactly one place says it.
 */
describe('a routing or usage sentence has one owner (#6634 问题 15)', () => {
  const descriptions = [...(TOOL_DEFS as { description: string }[]), ...SESSION_TOOL_DEFS].map((def) => def.description)
  const everything = [GUGU_PLATFORM_BLOCK, guguSessionSurfaceBlock('acp', 'claude', true), ...descriptions].join('\n')
  const count = (phrase: string) => everything.split(phrase).length - 1

  it.each([
    // message_rules: the backlog hint is the tool's; the prompt says the rules bind you and when to read them.
    ['advisory and never blocks', 'message_rules description'],
    ['before you speak there', '<gugu_environment>'],
    // contact_friend / message_invite: who accepts and what pending means are theirs.
    ['must accept before joining', 'contact_friend description'],
    ['Humans accept for themselves', 'message_invite description'],
    // session_spawn vs a harness worker: which one to reach for is the surface's routing sentence.
    ['not a session agent', 'surface routing'],
    // session_open_in_tab: when to call it is the surface's; its parameters are the tool's.
    ['instead of only reporting its path', 'surface routing'],
    // Text typed straight into the session is answered in printed output: said once, in <gugu_transport>.
    ['is read here: answer in your printed output', '<gugu_transport>'],
    // A reply sent elsewhere is not recapped in the session: said once, for every route (#6162 layer 1); no envelope repeats it.
    ["Don't recap a sent reply here", '<gugu_transport>'],
    // How to call a 咕咕 tool: said once, in <gugu_tools>; the surface block only names where the tools are.
    ['as their definitions specify', '<gugu_tools>'],
    // Who a message addresses: said once, in <gugu_collaboration>; to_user_ids keeps only its own constraint.
    ['a remembered name is not an address', '<gugu_collaboration>'],
    // Who a topic notifies: topic_open's.
    ['Only participants are notified', 'topic_open description'],
    // Which message a topic grows from: topic_open's source_message_id.
    ['never just the latest line', 'topic_open description'],
  ])('%s — only in the %s', (phrase) => {
    expect(count(phrase)).toBe(1)
  })

  it('the prompt no longer restates what the tools say', () => {
    for (const gone of [
      'Sending tools refuse', 'also waits for the human friend', 'people accept for themselves', 'what you print IS the answer',
      'intent=preview', 'A harness Task, Agent', 'GUI-visible Gugu conversation',
      // 2026-10-31 startup-context duplication pass: each said in a tool description or the delivery's arrival line already.
      'Invite with', 'use `owner_friends_list` then', 'for another of your sessions)', 'Plain names in text address nobody',
      'Check here before opening a second line', 'or installed Apps', 'the workspace App, `workspace__*`', 'invocation form',
    ]) {
      expect(everything).not.toContain(gone)
    }
  })
})

describe('tool usage belongs to schemas and assistant duplicates keep one owner', () => {
  it('retains product-specific delegation triggers and the catalog search boundary', () => {
    const surface = guguSessionSurfaceBlock('acp', 'claude', true)
    expect(surface).toContain('("start an agent", "spawn a helper")')
    expect(surface).toContain('Never substitute one for a requested Gugu session')
    expect(GUGU_PLATFORM_BLOCK).toContain("these tools are invisible to your harness's tool search")
  })

  it('keeps the shared list contract once in the platform instead of repeating it in fields', () => {
    expect(GUGU_PLATFORM_BLOCK).toContain('tool-specific limits override these defaults; "all" only where supported')
    expect(GUGU_PLATFORM_BLOCK).toContain('pass `next` as `rows`')
    expect(GUGU_PLATFORM_BLOCK).toContain('`name` matches a substring, `pinned` a boolean, `status` a status/detail')
    expect(GUGU_PLATFORM_BLOCK).toContain('`total` is after filtering')
    expect(GUGU_PLATFORM_BLOCK).toContain('not a current observation')
    expect(listRowsSchema.description).toBeUndefined()
    expect(agentStatusFilterSchema.description).toBeUndefined()
  })

  it('keeps App mutation rules in app_install and leaves its game example intact', () => {
    const install = APP_TOOL_DEFS.find(tool => tool.name === 'app_install')!
    expect(install.description).toContain('approval_chat_id: <that chat>')
    expect(install.description).toContain('Pending means wait')
    expect(install.description).toContain('Keep approval and outcome private')
    expect(GUGU_APPS_SEARCH_LINE).toContain('Keep the request and result private')
    expect(GUGU_APPS_SEARCH_LINE).toContain('approval_chat_id')
    expect(GUGU_APPS_SEARCH_LINE).toContain('chat_id shares an installer')
    expect(install.description).toContain('never edit installed files')
    expect(install.description).toContain('Switching an App on belongs to the person')
    expect(GUGU_APPS_SEARCH_LINE).not.toContain('Never edit')
    expect(GUGU_APPS_SEARCH_LINE).toContain('To install an App or change its version, use app_install.')
    expect(GUGU_APPS_SEARCH_LINE).toContain('when someone asks to play a game, call catalog_call app_search')
    // An example shaped like a quoted chat line is read as a real request (an agent started hosting werewolf).
    expect(GUGU_APPS_SEARCH_LINE).not.toMatch(/^>|\(from /m)
  })

  it('describes source_link the same way on session_spawn and session_message', () => {
    for (const name of ['session_spawn', 'session_message']) {
      const schema = SESSION_TOOL_DEFS.find(tool => tool.name === name)!.schema
      const json = z.toJSONSchema(schema, { io: 'input' })
      expect((json.properties!.source_link as { description: string }).description).toContain('Copy delivery source_link')
    }
  })
})
