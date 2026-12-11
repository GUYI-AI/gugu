/** Group steps share the productTour progress. There is no independent auto-start or account key. */
export const GROUP_BUILD_STEPS = ['menu', 'name', 'members'] as const
export type GroupBuildStep = (typeof GROUP_BUILD_STEPS)[number]
export const GROUP_INSIDE_STEPS = ['agent', 'task', 'mention', 'topic', 'details'] as const
export type GroupInsideStep = (typeof GROUP_INSIDE_STEPS)[number]
