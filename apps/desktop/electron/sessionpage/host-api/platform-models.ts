// The front door through which the desktop main process (main.ts) reaches the session backend for platform models (custom model forwarders, conversion routers, platform model selection and injection).
// Re-exports only: root code imports these names from here, never from ../session directly.
export { releaseCustomModelForwarders } from '../../session/main/core/agents/custom-model-forwarder'
export { releaseConversionRouters } from '../../session/main/core/agents/conversion-routers'
export { sessionPlatformModel } from '../../session/main/core/sessions/platform-model-selection'
export { emdashPlatformReleaseIntent } from '../../session/main/core/acp/emdash-platform-injector'
export const loadCustomModels = () => import('../../session/main/core/agents/custom-models')
export const loadContextThreshold = () => import('../../session/main/core/agents/context-threshold')
