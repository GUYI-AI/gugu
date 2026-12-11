import type { ExtensionSkill } from '@gugu/session-core/agents/plugins'
import { readSkillFolders } from './skill-folders'

/**
 * The skills in one extension's skills folder, read by the one skills-folder reader (`readSkillFolders`). Nothing here
 * throws: app_install and every session opening call it, and neither may fail over an App's skills.
 * Each problem is said with its App.
 */
export function readAppSkills(appId: string, skillsDir: string, onProblem: (message: string) => void): ExtensionSkill[] {
  return readSkillFolders(skillsDir, (message) => onProblem(`extension ${appId}: ${message}`))
    .map((skill) => ({ extensionId: appId, ...skill }))
}

/** The name an agent sees the server under — its tools read `mcp__<name>__<tool>`. */
export function appServerName(appId: string, serverName: string): string {
  return serverName === appId ? appId : `${appId}-${serverName}`
}
