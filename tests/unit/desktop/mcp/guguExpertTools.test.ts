// Experts: the agent's tools (expert_save / list / get / use) and the <expert> block its session is told at start.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { agentInstructionsText, instructionsInEffect, instructionsTold, instructionsToTell, readAgentInstructions, resetInstructionsToldForTests, writeAgentInstructions } from '@gugu/core/local/agent/agentInstructions'
import { groupRulesToTell, recordGroupRulesTold, resetSessionContextRulesForTests } from '@gugu/core/local/agent/groupRules'
// @ts-expect-error — the injected MCP server is an untyped .mjs; the runtime import works.
import { callTool, expertBlock, sessionContextOf, TOOL_DEFS } from '../../../../apps/desktop/electron/mcp/gugu-im-server.mjs'

const CONTEXT = { kind: 'social', supabaseUrl: 'https://db.example.test', anonKey: '', agentId: '00000000-0000-4000-8000-0000000000a1', getAccessToken: async () => '' }
const LEAD = { id: 'lead', name: '技术负责人', profession: '统筹分工', body: '# 技术负责人\n拆任务。' }
const MEMBER = { id: 'qa', name: '测试工程师', profession: '质量保障', body: '# 测试工程师\n补测试。' }
const TEAM = { id: 'team', name: '上线护航团', team_lead_id: 'lead', body: '# 上线护航团\n团里有谁。' }

describe('expertBlock', () => {
  it('carries the expert\'s body; a lead adds the team\'s body, a member is told the team it is in', () => {
    expect(expertBlock(MEMBER, null)).toBe('<expert name="测试工程师" profession="质量保障">\n# 测试工程师\n补测试。\n</expert>')
    expect(expertBlock(LEAD, TEAM)).toContain('# 技术负责人\n拆任务。\n# 上线护航团\n团里有谁。\n</expert>')
    expect(expertBlock(MEMBER, TEAM)).toContain('You are a member of the expert team "上线护航团"')
  })
})

describe('expert tools', () => {
  it('expert_save sends every field to save_expert and returns the id', async () => {
    const calls: unknown[] = []
    const restRpc = async (name: string, body: unknown) => { calls.push([name, body]); return 'e-1' }
    const out = await callTool(CONTEXT, 'expert_save', {
      name: 'X', profession: 'Y', category: 'data_ai', description: 'd', tags: ['a', 'b', 'c'], quick_prompts: ['1', '2', '3'], body: 'b',
    }, { restRpc })
    expect(JSON.parse(String(out))).toEqual({ expert_id: 'e-1' })
    expect(calls).toEqual([['save_expert', {
      p_expert_id: null, p_name: 'X', p_profession: 'Y', p_category: 'data_ai', p_description: 'd',
      p_tags: ['a', 'b', 'c'], p_quick_prompts: ['1', '2', '3'], p_body: 'b',
    }]])
  })

  // Skills ride the nine-argument save; without them the call above stays the eight-argument one every backend has.
  it('expert_save with skills sends them as p_skills; the schema refuses a skill name that is not kebab-case', async () => {
    const calls: unknown[] = []
    const restRpc = async (name: string, body: unknown) => { calls.push([name, body]); return 'e-1' }
    const skills = [{ name: 'csv-tidy', description: 'Tidy a CSV', body: '# csv-tidy\nsteps' }]
    await callTool(CONTEXT, 'expert_save', {
      name: 'X', profession: 'Y', category: 'data_ai', description: 'd', tags: ['a', 'b', 'c'], quick_prompts: ['1', '2', '3'], body: 'b', skills,
    }, { restRpc })
    expect(calls).toEqual([['save_expert', {
      p_expert_id: null, p_name: 'X', p_profession: 'Y', p_category: 'data_ai', p_description: 'd',
      p_tags: ['a', 'b', 'c'], p_quick_prompts: ['1', '2', '3'], p_body: 'b', p_skills: skills,
    }]])
    const save = (TOOL_DEFS as Array<{ name: string; schema: { safeParse: (value: unknown) => { success: boolean } } }>)
      .find((tool) => tool.name === 'expert_save')!
    const base = { name: 'X', profession: 'Y', category: 'data_ai', description: 'd', tags: ['a', 'b', 'c'], quick_prompts: ['1', '2', '3'], body: 'b' }
    expect(save.schema.safeParse({ ...base, skills: [{ ...skills[0], name: 'CSV Tidy' }] }).success).toBe(false)
    expect(save.schema.safeParse({ ...base, skills: [] }).success).toBe(true)
  })

  // The MCP server checks a call against the tool's schema before its handler runs: two tags never reach the database.
  it('expert_save\'s schema refuses two tags', () => {
    const save = (TOOL_DEFS as Array<{ name: string; schema: { safeParse: (value: unknown) => { success: boolean; error?: { issues: { path: unknown[] }[] } } } }>)
      .find((tool) => tool.name === 'expert_save')!
    const parsed = save.schema.safeParse({
      name: 'X', profession: 'Y', category: 'data_ai', description: 'd', tags: ['a', 'b'], quick_prompts: ['1', '2', '3'], body: 'b',
    })
    expect(parsed.success).toBe(false)
    expect(parsed.error?.issues.map((issue) => issue.path[0])).toEqual(['tags'])
  })

  // Every read is judged by the agent (identity.experts_as), not by the owner's token on the table.
  it('expert_use puts the expert on this agent and answers with its block, read as the agent', async () => {
    const calls: unknown[] = []
    const restRpc = async (name: string, body: unknown) => { calls.push([name, body]); return name === 'experts_as' ? [MEMBER] : null }
    const out = String(await callTool(CONTEXT, 'expert_use', { expert_id: 'qa' }, { restRpc }))
    expect(calls).toEqual([
      ['use_expert', { p_agent_user_id: '00000000-0000-4000-8000-0000000000a1', p_expert_id: 'qa', p_team_id: null }],
      ['experts_as', { p_as_user_id: '00000000-0000-4000-8000-0000000000a1', p_ids: ['qa'], p_kind: null }],
    ])
    expect(out).toContain('<expert name="测试工程师"')
  })

  const REVIEWER = { id: 'reviewer', version: '1.1.0', name: '代码审查专家', profession: '审查', category: 'engineering', description: 'd', tags: ['a', 'b', 'c'],
    quickPrompts: ['1', '2', '3'], summary: 's', localized: { 'en-US': { name: 'Reviewer', profession: 'Review', description: 'd', tags: ['a', 'b', 'c'], quickPrompts: ['4', '5', '6'], summary: 's' } } }
  const DOCUMENT = { ...REVIEWER, avatarUrl: 'https://site.test/reviewer.webp', body: '# 代码审查专家\n看改动。', skills: [{ name: 'checklist', description: 'when reviewing', body: '# checklist' }] }
  const expertMarket = async () => ({ experts: async () => ({ experts: [REVIEWER, { ...REVIEWER, id: 'installed' }], invalid: [] }), expert: async (id: string) => { expect(id).toBe('reviewer'); return DOCUMENT } })
  const own = { ...MEMBER, owner_user_id: 'owner', market_id: null, category: 'engineering', description: 'd', tags: ['a', 'b', 'c'], quick_prompts: ['1', '2', '3'],
    team_lead_id: null, team_member_ids: null, sort_order: 3 }

  it('expert_list: the account\'s experts read as the agent, then the market\'s it has not installed; the platform\'s old presets are not offered', async () => {
    const calls: unknown[] = []
    const restRpc = async (name: string, body: unknown) => { calls.push([name, body]); return [own, { ...own, id: 'copy', market_id: 'installed' }, { ...own, id: 'preset', owner_user_id: null }] }
    const items = JSON.parse(String(await callTool(CONTEXT, 'expert_list', {}, { restRpc, expertMarket }))).items
    expect(calls).toEqual([['experts_as', { p_as_user_id: '00000000-0000-4000-8000-0000000000a1', p_ids: null, p_kind: 'expert' }]])
    expect(items.map((item: { id: string; mine: boolean }) => [item.id, item.mine])).toEqual([['qa', true], ['copy', true], ['market:reviewer', false]])
    expect(items[2]).toEqual({ id: 'market:reviewer', name: '代码审查专家', profession: '审查', category: 'engineering', description: 'd', tags: ['a', 'b', 'c'], quick_prompts: ['1', '2', '3'], mine: false })
    // A host without a market lists the account's own.
    expect(JSON.parse(String(await callTool(CONTEXT, 'expert_list', {}, { restRpc }))).items).toHaveLength(2)
    // One that cannot be read costs only its own experts, and is said.
    const away = async () => ({ experts: async () => { throw new Error('download site answered 503') } })
    const partly = JSON.parse(String(await callTool(CONTEXT, 'expert_list', {}, { restRpc, expertMarket: away })))
    expect(partly).toMatchObject({ total: 2, market_error: 'The market could not be read: download site answered 503' })
    expect(partly.items.map((item: { id: string }) => item.id)).toEqual(['qa', 'copy'])
  })

  it('expert_get reads a saved expert or the market\'s, naming its skills; with skill, that skill\'s text', async () => {
    const restRpc = async (name: string, body: unknown) => {
      if (name === 'experts_as') return [own]
      expect([name, body]).toEqual(['expert_skills_as', { p_as_user_id: CONTEXT.agentId, p_expert_id: 'qa' }])
      return [{ name: 'csv', description: 'tables', body: '# csv' }]
    }
    const get = async (args: unknown) => JSON.parse(String(await callTool(CONTEXT, 'expert_get', args, { restRpc, expertMarket })))
    expect(await get({ expert_id: 'qa' })).toMatchObject({ id: 'qa', body: MEMBER.body, mine: true, skills: [{ name: 'csv', description: 'tables' }] })
    expect(await get({ expert_id: 'qa', skill: 'csv' })).toEqual({ name: 'csv', description: 'tables', body: '# csv' })
    expect(await get({ expert_id: 'market:reviewer' })).toMatchObject({ id: 'market:reviewer', body: DOCUMENT.body, mine: false, skills: [{ name: 'checklist', description: 'when reviewing' }] })
    expect(await get({ expert_id: 'market:reviewer', skill: 'checklist' })).toMatchObject({ body: '# checklist' })
    await expect(callTool(CONTEXT, 'expert_get', { expert_id: 'qa', skill: 'nope' }, { restRpc, expertMarket })).rejects.toThrow('has no skill nope')
    await expect(callTool(CONTEXT, 'expert_get', { expert_id: 'market:reviewer' }, { restRpc })).rejects.toThrow('does not read the expert market')
  })

  it('expert_use of a market expert installs it for the account first and puts on the account\'s copy', async () => {
    const calls: [string, Record<string, unknown>][] = []
    const restRpc = async (name: string, body: Record<string, unknown>) => { calls.push([name, body]); return name === 'install_market_expert' ? 'copy' : name === 'experts_as' ? [body.p_ids ? { ...own, id: 'copy' } : own] : null }
    await callTool(CONTEXT, 'expert_use', { expert_id: 'market:reviewer' }, { restRpc, expertMarket })
    expect(calls.map(([name]) => name)).toEqual(['experts_as', 'install_market_expert', 'use_expert', 'experts_as'])
    expect(calls[1]![1]).toMatchObject({ p_market_id: 'reviewer', p_version: '1.1.0', p_expert: { name: '代码审查专家', avatar: DOCUMENT.avatarUrl, body: DOCUMENT.body, skills: DOCUMENT.skills, localized: { 'en-US': { quick_prompts: ['4', '5', '6'] } } } })
    expect(calls[2]![1]).toMatchObject({ p_expert_id: 'copy' })
  })

  it('expert_use of a market expert the account has puts on that copy as it is: only a person updates it', async () => {
    const calls: [string, Record<string, unknown>][] = []
    const copy = { ...own, id: 'copy', market_id: 'reviewer', market_version: '1.0.0' }
    const restRpc = async (name: string, body: Record<string, unknown>) => { calls.push([name, body]); return name === 'experts_as' ? [copy] : null }
    await callTool(CONTEXT, 'expert_use', { expert_id: 'market:reviewer' }, { restRpc, expertMarket: async () => { throw new Error('read the market') } })
    expect(calls.map(([name]) => name)).toEqual(['experts_as', 'use_expert', 'experts_as'])
    expect(calls[1]![1]).toMatchObject({ p_expert_id: 'copy' })
  })

  it('expert_save does not write over a market expert', async () => {
    await expect(callTool(CONTEXT, 'expert_save', { expert_id: 'market:reviewer', name: 'X', profession: 'Y', category: 'data_ai', description: 'd', tags: ['a', 'b', 'c'], quick_prompts: ['1', '2', '3'], body: 'b' },
      { restRpc: async () => { throw new Error('saved') } })).rejects.toThrow('without expert_id')
  })
})

describe('session context', () => {
  const rest = (calls: string[] = []) => async (url: string) => {
    const path = new URL(url).pathname + new URL(url).search
    calls.push(path)
    const body = path.includes('/rpc/list_my_chats_as') ? []
      : path.includes('/users?') ? [{ display_name: 'A', gugu_number: null, bio: null, owner_user_id: null }]
        : path.includes('/rpc/agent_expert_as') ? [{ expert_id: 'lead', team_id: 'team' }]
          : path.includes('/rpc/experts_as') ? [LEAD, TEAM]
            : (() => { throw new Error(`unexpected ${path}`) })()
    return new Response(JSON.stringify(body), { status: 200 })
  }
  let home: string
  beforeEach(async () => { home = await mkdtemp(join(tmpdir(), 'gugu-instructions-')); vi.stubEnv('GUGU_HOME', home); resetInstructionsToldForTests(); resetSessionContextRulesForTests() })
  afterEach(async () => { vi.unstubAllEnvs(); await rm(home, { recursive: true, force: true }) })

  it('names the expert the agent carries, after its profile', async () => {
    const text = await sessionContextOf(CONTEXT, { fetch: rest() })
    expect(text).toMatch(/<\/agent_profile>\n<expert name="技术负责人" profession="统筹分工">\n# 技术负责人\n拆任务。\n# 上线护航团/)
    expect(text).not.toContain('<owner_instructions')
  })

  it('gives the owner\'s instructions after the expert, read from their file on this machine with no request', async () => {
    await writeAgentInstructions(CONTEXT.agentId, 'Answer in French.', '')
    const calls: string[] = []
    const text = await sessionContextOf(CONTEXT, { fetch: rest(calls) })
    expect(text).toMatch(/<\/expert>\n<owner_instructions>\nAnswer in French.\n<\/owner_instructions>/)
    expect(calls.some((call) => call.includes('instructions'))).toBe(false)
    expect(instructionsInEffect(CONTEXT.agentId, await readAgentInstructions(CONTEXT.agentId))).toBe(true)
  })

  it('a failed read leaves the session knowing nothing, also after one that succeeded; the next good read settles it', async () => {
    await writeAgentInstructions(CONTEXT.agentId, 'Answer in French.', '')
    const now = await readAgentInstructions(CONTEXT.agentId)
    const untold = () => ({ rules: groupRulesToTell(CONTEXT.agentId, 'room', 'Rule A'), instructions: instructionsToTell(CONTEXT.agentId, now) })
    const down = async () => new Response('{"message":"down"}', { status: 500 })
    expect(untold()).toEqual({ rules: null, instructions: null })

    await expect(sessionContextOf(CONTEXT, { fetch: down })).rejects.toThrow()
    expect(untold()).toEqual({ rules: { text: 'Rule A' }, instructions: now })

    expect(await sessionContextOf(CONTEXT, { fetch: rest() })).toContain('Answer in French.')
    recordGroupRulesTold(CONTEXT.agentId, 'room', 'Rule A')
    expect(untold()).toEqual({ rules: null, instructions: null })

    await expect(sessionContextOf(CONTEXT, { fetch: down })).rejects.toThrow()
    expect(untold()).toEqual({ rules: { text: 'Rule A' }, instructions: now })
  })

  it('rules and instructions cleared before a failed read are taken back afterwards: a resumed session may still follow them', async () => {
    await writeAgentInstructions(CONTEXT.agentId, 'Answer in French.', '')
    await sessionContextOf(CONTEXT, { fetch: rest() })
    recordGroupRulesTold(CONTEXT.agentId, 'room', 'Rule A')
    await writeAgentInstructions(CONTEXT.agentId, '', (await readAgentInstructions(CONTEXT.agentId)).hash)
    await expect(sessionContextOf(CONTEXT, { fetch: async () => new Response('{"message":"down"}', { status: 500 }) })).rejects.toThrow()

    expect(groupRulesToTell(CONTEXT.agentId, 'room', '')).toEqual({ text: null })
    const cleared = instructionsToTell(CONTEXT.agentId, await readAgentInstructions(CONTEXT.agentId))
    expect(agentInstructionsText(cleared!, instructionsTold(CONTEXT.agentId))).toContain('Your owner removed their instructions')
  })
})
