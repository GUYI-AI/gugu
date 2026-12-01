// Root mcp/app-tool-host.ts reaches the session backend only through this file.
export type { HumanToolKind } from '../../session/main/core/asks/human-tool-results'
export { humanToolPending, runHumanTool } from '../../session/main/core/asks/human-tool-wait'
export { FOLDER_PACKAGE_MAX_BYTES } from '../../session/main/core/extensions/received-packages'
