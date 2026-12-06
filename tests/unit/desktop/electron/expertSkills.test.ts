import { mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, test, vi } from 'vitest'

const { rpc, home } = vi.hoisted(() => ({ rpc: vi.fn(), home: { dir: '' } }))
vi.mock('../../../../apps/desktop/electron/supabase', () => ({ makeIdentityClient: () => ({ rpc }) }))
vi.mock('@gugu/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@gugu/core')>()),
  requireRuntimeAuth: async () => ({ accessToken: 'owner-token', userId: 'owner-1' }),
  resolveGuguHome: () => home.dir,
}))

import { expertSkillsForAgent } from '../../../../apps/desktop/electron/expert-skills'
import { readSkillFolders } from '../../../../apps/desktop/electron/session/main/core/agents/skill-folders'

const SKILLS = [
  { name: 'test-plan', description: 'When asked: what to test', body: '# Test plan\nList the risky paths first.' },
  { name: 'bug-report', description: 'Writing up a bug: steps, expected, actual', body: '# Bug report\nSteps first.' },
]
const provider = {} as Parameters<typeof expertSkillsForAgent>[0]

beforeEach(() => {
  rpc.mockReset()
  home.dir = mkdtempSync(join(tmpdir(), 'expert-skills-'))
})

function carrying(skills: unknown[] | null) {
  rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    if (name === 'agent_expert_as') return { data: skills === null ? [] : [{ expert_id: 'e-1', team_id: null }], error: null }
    if (name === 'experts_as') return { data: [{ id: (args.p_ids as string[])[0], skills }], error: null }
    throw new Error(`unexpected ${name}`)
  })
}

describe('expert skills for a session', () => {
  test('the carried expert\'s skills are laid out as skill folders the one skills-folder reader reads back', async () => {
    carrying(SKILLS)
    const skills = await expertSkillsForAgent(provider, 'agent-1')
    expect(rpc.mock.calls).toEqual([
      ['agent_expert_as', { p_as_user_id: 'agent-1' }],
      ['experts_as', { p_as_user_id: 'agent-1', p_ids: ['e-1'] }],
    ])
    expect(skills.map(({ extensionId, name, description }) => ({ extensionId, name, description }))).toEqual(
      SKILLS.map(({ name, description }) => ({ extensionId: 'expert', name, description })))
    const problems: string[] = []
    const read = readSkillFolders(join(skills[0]!.dir, '..'), (message) => problems.push(message))
    expect(problems).toEqual([])
    expect(read.map(({ name, description }) => ({ name, description })).sort((a, b) => a.name.localeCompare(b.name)))
      .toEqual(SKILLS.map(({ name, description }) => ({ name, description })).sort((a, b) => a.name.localeCompare(b.name)))
    expect(readFileSync(join(skills[0]!.dir, 'SKILL.md'), 'utf8')).toContain('\n---\n\n# Test plan\nList the risky paths first.\n')
  })

  test('the same set is written once; a changed set is a new folder, the old one is left for sessions using it', async () => {
    carrying(SKILLS)
    const first = await expertSkillsForAgent(provider, 'agent-1')
    expect((await expertSkillsForAgent(provider, 'agent-1'))[0]!.dir).toBe(first[0]!.dir)
    carrying([SKILLS[0]])
    const changed = await expertSkillsForAgent(provider, 'agent-1')
    expect(changed[0]!.dir).not.toBe(first[0]!.dir)
    expect(readdirSync(join(home.dir, 'expert-skills'))).toHaveLength(2)
  })

  test('no expert, or one without skills, brings none; a refused read fails loudly', async () => {
    carrying(null)
    expect(await expertSkillsForAgent(provider, 'agent-1')).toEqual([])
    carrying([])
    expect(await expertSkillsForAgent(provider, 'agent-1')).toEqual([])
    rpc.mockResolvedValue({ data: null, error: { message: 'permission denied' } })
    await expect(expertSkillsForAgent(provider, 'agent-1')).rejects.toThrow('agent_expert_as: permission denied')
  })
})
