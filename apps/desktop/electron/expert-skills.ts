import { createHash } from 'node:crypto'
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { stringify as stringifyYaml } from 'yaml'
import { requireRuntimeAuth, resolveGuguHome, type RuntimeAuthProvider } from '@gugu/core'
import type { ExtensionSkill } from '@gugu/session-core/agents/plugins'
import { EXPERT_SKILL_APP_ID } from '@shared/skill-library'
import { makeIdentityClient } from './supabase'

type ExpertSkill = { name: string; description: string; body: string }

/**
 * The skills of the expert an agent carries (identity.experts.skills, read as the agent), laid out as skill folders so they
 * reach the session the way an App's do (`appSkills` → the harness's own mount, or the catalog line). They live in the row,
 * so each set is written once under `<GUGU_HOME>/expert-skills/<digest of the set>/<name>/SKILL.md`: a running session's
 * folders are never rewritten under it, and a changed set is a new folder.
 */
export async function expertSkillsForAgent(authProvider: RuntimeAuthProvider, agentUserId: string): Promise<ExtensionSkill[]> {
  const { accessToken } = await requireRuntimeAuth(authProvider, 'expert skills')
  const identity = makeIdentityClient(accessToken)
  const carried = await identity.rpc('agent_expert_as', { p_as_user_id: agentUserId })
  if (carried.error) throw new Error(`agent_expert_as: ${carried.error.message}`)
  const expertId = (carried.data as { expert_id: string }[] | null)?.[0]?.expert_id
  if (!expertId) return []
  const rows = await identity.rpc('experts_as', { p_as_user_id: agentUserId, p_ids: [expertId] })
  if (rows.error) throw new Error(`experts_as: ${rows.error.message}`)
  const skills = ((rows.data as { skills?: ExpertSkill[] }[] | null)?.[0]?.skills) ?? []
  if (!skills.length) return []
  const root = join(resolveGuguHome(), 'expert-skills', createHash('sha256').update(JSON.stringify(skills)).digest('hex').slice(0, 16))
  if (!(await stat(root).catch(() => null))) {
    const staging = `${root}.${process.pid}.${Date.now()}`
    for (const skill of skills) {
      await mkdir(join(staging, skill.name), { recursive: true })
      await writeFile(join(staging, skill.name, 'SKILL.md'),
        `---\n${stringifyYaml({ name: skill.name, description: skill.description })}---\n\n${skill.body.trim()}\n`)
    }
    // Another session may have laid out the same set meanwhile: theirs is identical, keep it.
    await rename(staging, root).catch(async (error: NodeJS.ErrnoException) => {
      await rm(staging, { recursive: true, force: true })
      if (!(await stat(root).catch(() => null))) throw error
    })
  }
  return skills.map((skill) => ({ extensionId: EXPERT_SKILL_APP_ID, name: skill.name, description: skill.description, dir: join(root, skill.name) }))
}
