// Used by session-host-entry.ts and harness-catalog-probe-env.ts: the only way root reaches the session backend to boot the headless session host (the load* functions keep those modules lazy, loaded after the electron hook).
export * as electronShim from '../../session/headless/electron-shim'
export type { ProbePlatformCredentials } from '../../session/main/core/agents/harness-model-catalog'
export const loadEmbeddedBoot = () => import('../../session/main/embedded-boot')
export const loadHostWsServer = () => import('../../session/main/host-ws/server')
export const loadLogger = () => import('../../session/main/lib/logger')
