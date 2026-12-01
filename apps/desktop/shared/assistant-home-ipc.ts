// The assistant App's rules state (electron/assistant-home.ts). The renderer ↔ main contract, the one copy.

export const ASSISTANT_HOME_CHANNELS = {
  /** #1931 Whether the assistant here waits for its rules (invoke, no arguments → AssistantRulesState). */
  rulesState: 'assistant-home:rules-state',
  /** #1931 The same, each time it changes (main → every window, AssistantRulesState). */
  rulesStateChanged: 'assistant-home:rules-state-changed',
} as const

/**
 * #1931 `pending`: this machine needs the assistant's product rules (it lives here, or its setup started) and has none yet
 * — the assistant's sessions wait, its entry shows it preparing. `stuck`: and getting them truly failed (offline for the
 * whole retry window, or an App here holding its id that gugu does not put over).
 */
export type AssistantRulesState = { pending: boolean; stuck: boolean }
