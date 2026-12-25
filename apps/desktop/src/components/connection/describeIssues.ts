import type { TFunction } from 'i18next'
import type { MachineConnectionIssue } from './MachineConnectionNotice'

export type MachineContent = 'sessions' | 'settings' | 'automations' | 'actions' | 'apps' | 'folders'

/** Which machines, and what can still be seen of them. */
export function describeIssues(visible: readonly MachineConnectionIssue[], content: MachineContent, language: string, t: TFunction<'common'>) {
  const single = visible.length === 1 ? visible[0] : undefined
  const allOffline = visible.every(issue => issue.offline)
  const allCached = visible.every(issue => issue.cached)
  const someCached = visible.some(issue => issue.cached)
  const names = visible.slice(0, visible.length > 3 ? 2 : 3).map(issue => issue.name)
    .join(language.startsWith('zh') ? '、' : ', ')
  const subject = single
    ? single.detail ?? t(single.offline ? 'machineNotice.singleOffline' : 'machineNotice.singleUnreachable', { device: single.name })
    : t(allOffline ? 'machineNotice.manyOffline' : 'machineNotice.manyUnreachable', {
      count: visible.length,
      names: visible.length > 3 ? t('machineNotice.moreNames', { names }) : names,
    })
  const impact = allCached ? t('machineNotice.cached') : someCached ? t('machineNotice.partlyCached')
    : t(single ? 'machineNotice.unavailableOne' : 'machineNotice.unavailable', { content: t(`machineNotice.content.${content}`) })

  return { subject, impact }
}
