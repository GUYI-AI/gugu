import { useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { Button } from '@/components/ui/Button'
import { Sheet } from '@/components/ui/Sheet'
import { PhoneSheetHandle } from '../PhoneSheetHandle'
import { Check } from '@/lib/icons'
import { messageForUser } from '@/lib/userFacingError'
import { rendererLogger } from '@/lib/log'

const log = rendererLogger('phone-market/install')
type InstallResult = { state: 'installed' } | { state: 'failed'; reason?: string }

export type PhoneMarketInstallRow = {
  id: string
  name: string
  status?: 'offline' | 'checking' | 'unavailable' | 'installed' | 'update'
  install?: () => Promise<boolean>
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
  const [results, setResults] = useState<Record<string, InstallResult>>({})
  const busy = useRef(false)
  const ordered = [...rows].sort((a, b) => Number(!!b.install) - Number(!!a.install) || Number(b.status === 'installed') - Number(a.status === 'installed'))
  const chosen = rows.filter(row => row.install && selected.has(row.id))
  const retry = chosen.some(row => results[row.id]?.state === 'failed')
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
        let result: InstallResult
        try {
          result = await row.install?.() === true ? { state: 'installed' } : { state: 'failed' }
        } catch (error) {
          const reason = messageForUser(error)
          log.warn({ deviceId: row.id, error: reason }, 'Device installation did not complete')
          result = { state: 'failed', reason }
        }
        setResults(current => ({ ...current, [row.id]: result }))
        if (result.state === 'installed') setSelected(current => new Set([...current].filter(id => id !== row.id)))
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
        {ordered.map(row => renderInstallDevice(row, { result: results[row.id], selected, running, toggle, t }))}
        {!rows.length && <p className="phone-market-status">{t('phoneMarket.noComputers')}</p>}
      </div>
      <Button variant="primary" className="phone-market-install-submit" onClick={() => void install()}
        disabled={!chosen.length || !!running} data-testid="phone-market-install-confirm">
        {t(retry ? 'phoneMarket.retry' : 'phoneMarket.install')}
      </Button>
    </div>
  </Sheet>
}

function renderInstallDevice(row: PhoneMarketInstallRow, {
  result, selected, running, toggle, t,
}: {
  result: InstallResult | undefined
  selected: ReadonlySet<string>
  running: string | null
  toggle: (id: string) => void
  t: TFunction<'main'>
}) {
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
}
