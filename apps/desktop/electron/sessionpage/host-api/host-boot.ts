// Used by session-host-entry.ts and harness-catalog-probe-env.ts: the only way root reaches the session backend to boot the headless session host (the boot sequence, its electron hook and lazy loads live in session/headless/session-host-boot.ts).
export { startHeadlessSessionHost } from '../../session/headless/session-host-boot'
export type { ProbePlatformCredentials } from '../../session/main/core/agents/harness-model-catalog'
