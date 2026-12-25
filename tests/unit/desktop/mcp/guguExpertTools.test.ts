// Experts: the agent's tools (expert_save / list / get / use) and the <expert> block its session is told at start.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { instructionsInEffect, readAgentInstructions, resetInstructionsToldForTests, writeAgentInstructions } from '@gugu/core/local/agent/agentInstructions'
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

  it('expert_list reads as the agent and shows each expert\'s card, and whether it is the account\'s own', async () => {
    const calls: unknown[] = []
    const row = { ...MEMBER, slug: 'qa', kind: 'expert', category: 'engineering', description: 'd', tags: ['a', 'b', 'c'], quick_prompts: ['1', '2', '3'],
      owner_user_id: null, team_lead_id: null, team_member_ids: null, sort_order: 3 }
    const restRpc = async (name: string, body: unknown) => { calls.push([name, body]); return [row] }
    const out = await callTool(CONTEXT, 'expert_list', { kind: 'expert' }, { restRpc })
    expect(calls).toEqual([['experts_as', { p_as_user_id: '00000000-0000-4000-8000-0000000000a1', p_ids: null, p_kind: 'expert' }]])
    expect(JSON.parse(String(out)).items).toEqual([{
      id: 'qa', kind: 'expert', name: '测试工程师', profession: '质量保障', category: 'engineering', description: 'd',
      tags: ['a', 'b', 'c'], quick_prompts: ['1', '2', '3'], mine: false,
    }])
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
  beforeEach(async () => { home = await mkdtemp(join(tmpdir(), 'gugu-instructions-')); vi.stubEnv('GUGU_HOME', home); resetInstructionsToldForTests() })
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
})
