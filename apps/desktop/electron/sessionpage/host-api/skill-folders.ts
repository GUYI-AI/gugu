// Used by app-session-mcp.ts and the expert skills of a session: the only way root reaches the session backend for App skills and App server names (apart from apps.ts: the session backend imports that file, which must stay a near-leaf).
export { appServerName, readAppSkills } from '../../session/main/core/agents/app-skills'
export { fetchPinnedFolder } from '../../session/main/core/skill-library/pinned-folder'
