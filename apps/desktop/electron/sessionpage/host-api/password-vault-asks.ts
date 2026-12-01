// Root password-vault/beta-messages.ts reaches the session backend only through this file; both stay lazy, like the dynamic imports they replace.
export const loadAsks = () => import('../../session/main/core/asks')
export const loadSessionTimelineService = () => import('../../session/main/core/session-timeline/service')
