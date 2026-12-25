import type { TFunction } from 'i18next'
import type { MachineConnectionIssue } from './MachineConnectionNotice'

export type MachineContent = 'sessions' | 'settings' | 'automations' | 'actions' | 'apps' | 'folders'

function machineNames(visible: readonly MachineConnectionIssue[], language: string, t: TFunction<'common'>) {
  const names = visible.slice(0, visible.length > 3 ? 2 : 3).map(issue => issue.name)
    .join(language.startsWith('zh') ? '、' : ', ')
  return visible.length > 3 ? t('machineNotice.moreNames', { names }) : names
}

/** A whole page with nothing to show because every computer it needs is off: its title and what to do. */
export function offlinePage(issues: readonly MachineConnectionIssue[], language: string, t: TFunction<'common'>) {
  if (issues.length === 0 || !issues.every(issue => issue.offline)) return undefined
  const names = machineNames(issues, language, t)
  return issues.length === 1
    ? { title: t('machineNotice.pageOffline', { names }), hint: t('machineNotice.pageOfflineHint') }
    : { title: t('machineNotice.pageOfflineMany', { names }), hint: t('machineNotice.pageOfflineHintMany') }
}

/** Which machines, and what can still be seen of them. */
export function describeIssues(visible: readonly MachineConnectionIssue[], content: MachineContent, language: string, t: TFunction<'common'>) {
  const single = visible.length === 1 ? visible[0] : undefined
  const allOffline = visible.every(issue => issue.offline)
  const allCached = visible.every(issue => issue.cached)
  const someCached = visible.some(issue => issue.cached)
  const subject = single
    ? single.detail ?? t(single.offline ? 'machineNotice.singleOffline' : 'machineNotice.singleUnreachable', { device: single.name })
    : t(allOffline ? 'machineNotice.manyOffline' : 'machineNotice.manyUnreachable', {
      count: visible.length,
      names: machineNames(visible, language, t),
    })
  const impact = allCached ? t('machineNotice.cached') : someCached ? t('machineNotice.partlyCached')
    : t(single ? 'machineNotice.unavailableOne' : 'machineNotice.unavailable', { content: t(`machineNotice.content.${content}`) })

  return { subject, impact }
}
