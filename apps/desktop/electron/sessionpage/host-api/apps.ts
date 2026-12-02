// Used by extension-gateway.ts and extension-session-mcp.ts: the only way root reaches the session backend for App programs, the market and App authoring.
export { declaredPermissions } from '../../session/main/core/apps/app-authoring'
export { withAppProgramAccess } from '../../session/main/core/apps/app-program-access'
export { agentAddress, agentToolsOf, callerMeta, handedAs, programFailureReason, toolVisibleTo } from '../../session/main/core/apps/app-programs'
export type { Caller, CallerSessionContext, AppProgram, AppPrograms } from '../../session/main/core/apps/app-programs'
export { compatRefusal } from '../../session/main/core/apps/market-catalog'
