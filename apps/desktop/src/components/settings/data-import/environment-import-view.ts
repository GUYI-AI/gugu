import type { AppSettings } from '@shared/core/app-settings'
import { ENVIRONMENT_IMPORT_CATEGORIES, type EnvironmentImportCategory } from '@shared/core/session-import/environment-import'
import type { ImportProvider } from './import-providers'

export const categoryLabelKey = (category: EnvironmentImportCategory) => ({
  tasks: 'settings.dataImport.tasks', configuration: 'settings.dataImport.configuration',
  skills: 'settings.dataImport.skills', connectors: 'settings.dataImport.connectors',
} as const)[category]

export function groupImportProviders(providers: readonly ImportProvider[]) {
  const groups = new Map<string, { id: string; label: string; providers: ImportProvider[] }>()
  for (const provider of providers) {
    const id = provider.sourceId ?? provider.id
    let group = groups.get(id)
    if (!group) { group = { id, label: provider.sourceLabel ?? provider.label, providers: [] }; groups.set(id, group) }
    group.providers.push(provider)
  }
  return [...groups.values()]
}

/** The category rows a source shows: the categories it has a provider for, in the page's order. */
export function groupCategories(providers: readonly ImportProvider[]): readonly EnvironmentImportCategory[] {
  if (providers[0]?.historyOnly) return ['tasks']
  const has = (category: EnvironmentImportCategory) => providers.some(provider => (provider.category ?? 'tasks') === category)
  return ENVIRONMENT_IMPORT_CATEGORIES.filter(has)
}

export function outcomeLabelKey(status?: string, reason?: string) {
  if (status === 'imported') return 'settings.dataImport.outcomeImported' as const
  if (status === 'existing') return 'settings.dataImport.outcomeExists' as const
  if (reason === 'switched-off') return 'settings.dataImport.outcomeSwitchedOff' as const
  if (reason === 'both-changed') return 'settings.dataImport.outcomeBothChanged' as const
  if (reason === 'source-changed') return 'settings.dataImport.outcomeChanged' as const
  if (reason?.startsWith('missing-') || reason === 'source-missing') return 'settings.dataImport.outcomeMissing' as const
  if (status === 'conflict') return 'settings.dataImport.outcomeConflict' as const
  return status === 'failed' ? 'settings.dataImport.outcomeFailed' as const : 'settings.dataImport.outcomeUnsupported' as const
}

/** Old persisted preferences only covered sessions, and must not silently opt in to new categories. */
export function syncCategoryEnabled(categories: readonly EnvironmentImportCategory[] | undefined, category: EnvironmentImportCategory = 'tasks') {
  return (categories ?? ['tasks']).includes(category)
}


type StoredCategoryGroup = NonNullable<AppSettings['dataImport']['owners'][string]['categoryResults']>[number]
export type CategoryGroup = Omit<StoredCategoryGroup, 'items'> & { items: readonly StoredCategoryGroup['items'][number][] }

/**
 * Each category's current result, not a log of runs: per category the latest run that changed something. A run that
 * found every item already here imported nothing, so it is no result. Sessions add up over the runs. Used where results
 * are kept and where they are shown.
 */
export function currentCategoryResults<T extends CategoryGroup>(groups: readonly T[]): T[] {
  const latest = new Map<string, T>()
  const sessions = new Map<string, number>()
  for (const group of groups) {
    if (!group.sessions && !group.items.some(item => item.status !== 'existing')) continue
    if (group.sessions) sessions.set(group.providerId, (sessions.get(group.providerId) ?? 0) + group.sessions)
    const kept = latest.get(group.providerId)
    if (!kept || group.finishedAt > kept.finishedAt) latest.set(group.providerId, group)
  }
  return [...latest.values()].sort((a, b) => b.finishedAt - a.finishedAt)
    .map(group => sessions.has(group.providerId) ? { ...group, sessions: sessions.get(group.providerId) } : group)
}
