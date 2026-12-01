// Used by extension-gateway.ts and extension-session-mcp.ts: the only way root reaches the session backend for App programs, the market and App authoring.
export { declaredPermissions } from '../../session/main/core/extensions/extension-authoring'
export { withExtensionProgramAccess } from '../../session/main/core/extensions/extension-program-access'
export { agentAddress, agentToolsOf, callerMeta, handedAs, programFailureReason, toolVisibleTo } from '../../session/main/core/extensions/extension-programs'
export type { Caller, CallerSessionContext, ExtensionProgram, ExtensionPrograms } from '../../session/main/core/extensions/extension-programs'
export { compatRefusal } from '../../session/main/core/extensions/market-catalog'
