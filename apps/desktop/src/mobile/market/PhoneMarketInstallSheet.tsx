import { useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { Sheet } from '@/components/ui/Sheet'
import { PhoneSheetHandle } from '../PhoneSheetHandle'
import { Check } from '@/lib/icons'
import { messageForUser } from '@/lib/userFacingError'
import { rendererLogger } from '@/lib/log'
import { PhoneAgentInstallUnconfirmed } from './phoneAgentInstall'

const log = rendererLogger('phone-market/install')
type InstallResult = { state: 'installed' | 'unconfirmed' } | { state: 'failed'; reason?: string }

export type PhoneMarketInstallRow = {
  id: string
  name: string
  status?: 'offline' | 'checking' | 'unavailable' | 'installed' | 'update'
  /** True: installed. False: it failed. 'cancelled': the person said no on the permission sheet, and nothing was asked of the computer. */
  install?: () => Promise<boolean | 'cancelled'>
}

export function PhoneMarketInstallSummary({ rows }: { rows: readonly (PhoneMarketInstallRow & { present: boolean })[] }) {
  const { t, i18n } = useTranslation('main')
  const installed = rows.filter(row => row.present).map(row => row.name)
  const updates = rows.filter(row => row.status === 'update').map(row => row.name)
  if (!installed.length) return null
  const list = new Intl.ListFormat(i18n.language)
  return <p className="phone-market-target-summary" role="status">
    {t('phoneMarket.installedOn', { devices: list.format(installed) })}
    {updates.length > 0 ? ` · ${t('phoneMarket.updateOn', { devices: list.format(updates) })}` : null}
  </p>
}

export function PhoneMarketInstallSheet({ rows, onClose }: {
  rows: readonly PhoneMarketInstallRow[]
  onClose(): void
}) {
  const { t } = useTranslation('main')
  const titleId = useId()
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set())
  const [running, setRunning] = useState<string | null>(null)
  const [results, setResults] = useState<Partial<Record<string, InstallResult>>>({})
  const busy = useRef(false)
  const ordered = [...rows].sort((a, b) => Number(!!b.install) - Number(!!a.install) || Number(b.status === 'installed') - Number(a.status === 'installed'))
  const chosen = rows.filter(row => row.install && selected.has(row.id))
  const close = () => { if (!busy.current) onClose() }
  const toggle = (id: string) => setSelected(previous => {
    const next = new Set(previous)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })
  const install = async () => {
    if (busy.current || !chosen.length) return
    busy.current = true
    let complete = true
    try {
      for (const row of chosen) {
        setRunning(row.id)
        let result: InstallResult | undefined
        try {
          const installed = await row.install?.()
          // Cancelled is no result: the row goes back to what the computer reads, still chosen.
          if (installed !== 'cancelled') result = installed ? { state: 'installed' } : { state: 'failed' }
        } catch (error) {
          const reason = messageForUser(error)
          log.warn({ deviceId: row.id, error: reason }, 'Device installation did not complete')
          result = error instanceof PhoneAgentInstallUnconfirmed ? { state: 'unconfirmed' } : { state: 'failed', reason }
        }
        setResults(current => ({ ...current, [row.id]: result }))
        if (result?.state === 'installed') setSelected(current => new Set([...current].filter(id => id !== row.id)))
        else complete = false
      }
    } finally {
      busy.current = false
      setRunning(null)
    }
    if (complete) onClose()
  }
  return <Sheet onClose={close} closeOnBackdrop={!running} mobileFitContent titleId={titleId} testId="phone-market-install-sheet">
    <div className="phone-market-install-sheet">
      <PhoneSheetHandle onDismiss={close} disabled={!!running} />
      <h2 id={titleId}>{t('phoneMarket.chooseComputers')}</h2>
      <div className="phone-market-install-devices" role="group" aria-labelledby={titleId}>
        {ordered.map(row => {
          const result = results[row.id]
          const installed = row.status === 'installed' || result?.state === 'installed'
          const checked = installed || selected.has(row.id)
          const state = running === row.id ? 'installing' : result?.state ?? row.status
          return <div key={row.id}>
            <Button role="checkbox" aria-checked={checked} variant="ghost"
              className="phone-market-install-device" disabled={!!running || !row.install || installed}
              data-testid={`phone-market-install-device-${row.id}`} onClick={() => toggle(row.id)}>
              <span className="phone-market-check" data-checked={checked || undefined} aria-hidden>
                {checked && <Check size={14} />}
              </span>
              <span className="phone-market-install-name">{row.name}</span>
              {state && <span className="phone-market-status">{t(`phoneMarket.deviceState.${state}`)}</span>}
            </Button>
            {state === 'failed' && result?.state === 'failed' && result.reason &&
              <p className="phone-market-install-error" role="alert">{result.reason}</p>}
          </div>
        })}
        {!rows.length && <p className="phone-market-status">{t('phoneMarket.noComputers')}</p>}
      </div>
      <Button variant="primary" className="phone-market-install-submit" onClick={() => void install()}
        disabled={!chosen.length || !!running} data-testid="phone-market-install-confirm">
        {t(chosen.some(row => results[row.id]?.state === 'failed') ? 'phoneMarket.retry' : 'phoneMarket.install')}
      </Button>
    </div>
  </Sheet>
}
