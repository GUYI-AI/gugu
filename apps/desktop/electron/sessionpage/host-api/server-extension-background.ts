// Root server/extension-background.ts reaches the session backend only through this file (kept apart from server.ts: it loads Electron and the session logger, which the gugu-server CLIs must not).
export type { BackgroundRuntime } from '../../session/main/core/extensions/extension-background'
export const loadExtensionBridge = () => import('../../session/main/core/extensions/extension-bridge')
export { applyExtensionCorsGrant, decideExtensionRequest, extensionCorsRequest } from '../../session/main/core/extensions/extension-network-policy'
export { setupExtensionProtocol } from '../../session/main/core/extensions/extension-protocol'
export type { ExtensionBundle } from '../../session/main/core/extensions/extension-protocol'
export { extensionsService } from '../../session/main/core/extensions/extensions-root'
export const loadFileSync = () => import('../../session/main/core/extensions/file-sync')
export { log } from '../../session/main/lib/logger'
