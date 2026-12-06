// Experts: the agent's tools (expert_save / list / get / use) and the <expert> block its session is told at start.
import { describe, expect, it } from 'vitest'
// @ts-expect-error — the injected MCP server is an untyped .mjs; the runtime import works.
import { callTool, expertBlock, sessionContextOf, TOOL_DEFS } from '../../../../apps/desktop/electron/mcp/gugu-im-server.mjs'

const CONTEXT = { kind: 'social', supabaseUrl: 'https://db.example.test', anonKey: '', agentId: 'agent-1', getAccessToken: async () => '' }
const LEAD = { id: 'lead', name: '技术负责人', profession: '统筹分工', body: '# 技术负责人\n拆任务。' }
const MEMBER = { id: 'qa', name: '测试工程师', profession: '质量保障', body: '# 测试工程师\n补测试。' }
const TEAM = { id: 'team', name: '上线护航团', team_lead_id: 'lead', body: '# 上线护航团\n团里有谁。' }

describe('expertBlock', () => {
  it('carries the expert\'s body; a lead adds the team\'s body, a member is told the team it is in', () => {
    expect(expertBlock(MEMBER, null)).toBe('<expert name="测试工程师" profession="质量保障">\n# 测试工程师\n补测试。\n</expert>')
    expect(expertBlock(LEAD, TEAM)).toContain('# 技术负责人\n拆任务。\n# 上线护航团\n团里有谁。\n</expert>')
    expect(expertBlock(MEMBER, TEAM)).toContain('You are a member of the expert team "上线护航团"')
  })

  it('names the expert\'s own skills, which the session mounts with its others', () => {
    const block = expertBlock({ ...MEMBER, skills: [{ name: 'test-plan', description: 'd', body: 'b' }, { name: 'bug-report', description: 'd', body: 'b' }] }, null)
    expect(block).toContain("This expert's own skills, read before your other skills when a request fits: test-plan, bug-report.\n</expert>")
    expect(expertBlock({ ...MEMBER, skills: [] }, null)).not.toContain('own skills')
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
      p_tags: ['a', 'b', 'c'], p_quick_prompts: ['1', '2', '3'], p_body: 'b', p_skills: null,
    }]])
  })

  // Skills are a whole replacement; left out (null) the database keeps the ones the expert has.
  it('expert_save sends the expert\'s skills; its schema refuses a skill name that is no folder name', async () => {
    const calls: unknown[] = []
    const restRpc = async (name: string, body: unknown) => { calls.push([name, body]); return 'e-1' }
    const skills = [{ name: 'brand-voice', description: 'When writing copy', body: '# Brand voice\nshort sentences' }]
    await callTool(CONTEXT, 'expert_save', {
      name: 'X', profession: 'Y', category: 'data_ai', description: 'd', tags: ['a', 'b', 'c'], quick_prompts: ['1', '2', '3'], body: 'b', skills,
    }, { restRpc })
    expect((calls[0] as [string, Record<string, unknown>])[1].p_skills).toEqual(skills)
    const save = (TOOL_DEFS as Array<{ name: string; schema: { safeParse: (value: unknown) => { success: boolean } } }>)
      .find((tool) => tool.name === 'expert_save')!
    expect(save.schema.safeParse({
      name: 'X', profession: 'Y', category: 'data_ai', description: 'd', tags: ['a', 'b', 'c'], quick_prompts: ['1', '2', '3'], body: 'b',
      skills: [{ ...skills[0], name: 'Brand Voice' }],
    }).success).toBe(false)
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
      ['use_expert', { p_agent_user_id: 'agent-1', p_expert_id: 'qa', p_team_id: null }],
      ['experts_as', { p_as_user_id: 'agent-1', p_ids: ['qa'], p_kind: null }],
    ])
    expect(out).toContain('<expert name="测试工程师"')
  })

  it('expert_list reads as the agent and shows each expert\'s card, and whether it is the account\'s own', async () => {
    const calls: unknown[] = []
    const row = { ...MEMBER, slug: 'qa', kind: 'expert', category: 'engineering', description: 'd', tags: ['a', 'b', 'c'], quick_prompts: ['1', '2', '3'],
      owner_user_id: null, team_lead_id: null, team_member_ids: null, sort_order: 3 }
    const restRpc = async (name: string, body: unknown) => { calls.push([name, body]); return [row] }
    const out = await callTool(CONTEXT, 'expert_list', { kind: 'expert' }, { restRpc })
    expect(calls).toEqual([['experts_as', { p_as_user_id: 'agent-1', p_ids: null, p_kind: 'expert' }]])
    expect(JSON.parse(String(out)).items).toEqual([{
      id: 'qa', kind: 'expert', name: '测试工程师', profession: '质量保障', category: 'engineering', description: 'd',
      tags: ['a', 'b', 'c'], quick_prompts: ['1', '2', '3'], mine: false,
    }])
  })
})

describe('session context', () => {
  it('names the expert the agent carries, after its profile', async () => {
    const fetch = async (url: string) => {
      const path = new URL(url).pathname + new URL(url).search
      const body = path.includes('/rpc/list_my_chats_as') ? []
        : path.includes('/users?') ? [{ display_name: 'A', gugu_number: null, bio: null, owner_user_id: null }]
          : path.includes('/rpc/agent_expert_as') ? [{ expert_id: 'lead', team_id: 'team' }]
            : path.includes('/rpc/experts_as') ? [LEAD, TEAM]
              : (() => { throw new Error(`unexpected ${path}`) })()
      return new Response(JSON.stringify(body), { status: 200 })
    }
    const text = await sessionContextOf(CONTEXT, { fetch })
    expect(text).toMatch(/<\/agent_profile>\n<expert name="技术负责人" profession="统筹分工">\n# 技术负责人\n拆任务。\n# 上线护航团/)
  })
})
