import { join } from 'node:path'
import type { ExtensionSkill } from '@gugu/session-core/agents/plugins'
import { LIBRARY_SKILL_EXTENSION_ID } from '@shared/skill-library'

/** What an App line names; extension-session-mcp.ts's ExtensionAgentApp is one. */
type AgentAppLine = { extensionId: string; name: string; instructions: string }

/** The same capability description at session opening and after the session installs an App. */
export const appLine = (app: AgentAppLine) => `- ${app.name} (${app.extensionId}): ${app.instructions}`
/** #1800 A skill from the person's skill library is not an App's: say where it is from. */
const skillOrigin = (skill: ExtensionSkill) => skill.extensionId === LIBRARY_SKILL_EXTENSION_ID ? 'skill library' : `App ${skill.extensionId}`
export const skillLine = (skill: ExtensionSkill) => `- ${skill.name} (${skillOrigin(skill)}): ${skill.description}\n  ${join(skill.dir, 'SKILL.md')}`
export const skillUseLine = (skill: ExtensionSkill) =>
  `For the rest of this conversation, when a request fits the ${skill.name} skill above (${skill.description}), ` +
  `read its SKILL.md first instead of working it out with your own tools; the request does not have to name the App.`
