// Used by extension-session-mcp.ts: the only way root reaches the session backend for App skills and App server names (apart from extensions.ts: the session backend imports that file, which must stay a near-leaf).
export { extensionServerName, readExtensionSkills } from '../../session/main/core/extensions/extension-skills'
