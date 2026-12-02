// The front door through which the desktop main process (main.ts) reaches the session backend for platform models (custom model forwarders, conversion routers, platform model selection and injection).
// Re-exports only: root code imports these names from here, never from ../session directly.
export const loadCustomModels = () => import('../../session/main/core/agents/custom-models')
export const loadContextThreshold = () => import('../../session/main/core/agents/context-threshold')
