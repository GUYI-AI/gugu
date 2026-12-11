import { useTranslation } from 'react-i18next'
import { AppIcon } from '@renderer/lib/components/app-icon'
import type { Reading } from '@/lib/replica'
import { Check } from '@/lib/icons'
import { RefreshFailed } from '../ui/RefreshFailed'
import type { BringRow } from './first-run-bring'

export function FirstRunBring({ homes, rows, ticked, disabled, onToggle }: {
  homes: Reading<unknown>; rows: readonly BringRow[]; ticked: (id: string) => boolean; disabled: boolean; onToggle: (id: string) => void
}) {
  const { t } = useTranslation('main')
  if (homes.state === 'error') return <RefreshFailed reading={homes} />
  if (!rows.length) return null
  const line = (row: BringRow) => {
    const items = [...(row.signIn === 'terminal' ? [t('firstRun.bringSignIn')] : []),
      ...row.groups.map((id) => id === 'settings' ? t('firstRun.bringSettings') : t(`agentHome.groups.${id}`))].join(t('firstRun.bringSeparator'))
    return row.signIn === 'relogin' ? t('firstRun.bringClaudeRelogin', { items, version: row.version }) : items
  }
  return (
    <section className="first-run-bring" aria-labelledby="first-run-bring-title" data-testid="first-run-bring">
      <div>
        <h2 id="first-run-bring-title">{t('firstRun.bringTitle')}</h2>
        <p>{t(rows.some((row) => row.signIn === 'relogin') ? 'firstRun.bringSubRelogin' : 'firstRun.bringSub')}</p>
      </div>
      <div className="first-run-bring-list">
        {rows.map((row) => (
          <label key={row.id} className="first-run-bring-row" data-selected={ticked(row.id)} data-testid={`first-run-bring-${row.id}`}>
            <input type="checkbox" className="first-run-harness-input" checked={ticked(row.id)} disabled={disabled} onChange={() => onToggle(row.id)} />
            <AppIcon id={row.id} size={32} />
            <span className="first-run-bring-text"><b>{row.name}</b><small>{line(row)}</small></span>
            <span className="first-run-harness-check" aria-hidden>{ticked(row.id) ? <Check size={12} /> : null}</span>
          </label>
        ))}
      </div>
    </section>
  )
}
