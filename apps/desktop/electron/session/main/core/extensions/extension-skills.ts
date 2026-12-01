import type { ExtensionSkill } from '@gugu/session-core/agents/plugins'
import { readSkillFolders } from '../agents/skill-folders'

/**
 * The skills in one extension's skills folder, read by the one skills-folder reader (`readSkillFolders`). Nothing here
 * throws: app_install, app_check and every session opening call it, and none of them may fail over an App's skills.
 * Each problem is said with its App.
 */
export function readExtensionSkills(extensionId: string, skillsDir: string, onProblem: (message: string) => void): ExtensionSkill[] {
  return readSkillFolders(skillsDir, (message) => onProblem(`extension ${extensionId}: ${message}`))
    .map((skill) => ({ extensionId, ...skill }))
}

/** The name an agent sees the server under — its tools read `mcp__<name>__<tool>`. */
export function extensionServerName(extensionId: string, serverName: string): string {
  return serverName === extensionId ? extensionId : `${extensionId}-${serverName}`
}
