import type { HarnessCatalogState } from '@main/core/agents/harness-model-catalog'

/** Canonical Fast tier; eligibility still comes from the native current-model option. Absent = the person's own config. */
export function codexStartupFastTier(input: {
  enabled: boolean; model?: string | null; catalog: HarnessCatalogState | null;
}): 'priority' | undefined {
  if (!input.enabled || input.catalog?.kind !== 'ready') return undefined
  if (input.model && input.catalog.selected !== input.model) return undefined
  const fast = input.catalog.fastMode
  return fast?.configId === 'fast' && ['on', 'off'].every(id => fast.available.some(option => option.id === id))
    ? 'priority' : undefined
}
