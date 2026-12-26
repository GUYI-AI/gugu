// The password tools load the session timeline and the session's tabs on demand.
export const loadSessionTimelineService = () => import('../../session/main/core/session-timeline/service')
export const loadOpenPasswordRequests = () => import('../open-password-requests')
export const loadSessionTabs = () => import('../../session/main/core/browser/computer-tabs')
