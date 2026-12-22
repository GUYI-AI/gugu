import type { AgentSettingsTab } from './types'

const availableTabs = new Set<unknown>(['profile', 'instructions', 'share-act', 'tasks', 'aimodel', 'webhooks'])

/** Old links to removed panes resolve to the working profile instead of an empty pane. */
export function resolveAgentSettingsTab(tab: unknown): AgentSettingsTab {
  if (!availableTabs.has(tab)) return 'profile'
  return tab as AgentSettingsTab
}
