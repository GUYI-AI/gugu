import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { SettingsGroup, SettingsNote, SettingsRow } from '@/components/settings/SettingsPrimitives'
import { platform } from '@/platform'
import { IOSCalendarPermissionError, iosCalendarPermissions as client, type IOSCalendarSnapshot } from './iosCalendarPermissions'
import { iosCalendarConnection } from './iosCalendarConnection'
import { useReplica } from '@/lib/replica'
import { waitForCalendarAppActive } from './waitForCalendarAppActive'

type CalendarChangeOperation = 'connect' | 'disconnect'

type PermissionRead =
  | { kind: 'loading' }
  | { kind: 'changing'; operation: CalendarChangeOperation }
  | { kind: 'ready'; status: IOSCalendarSnapshot; message?: string }
  | { kind: 'failed'; message: string }

const STATUS_TEXT = {
  notDetermined: 'iosCalendar.notAuthorized', denied: 'iosCalendar.notAuthorized', restricted: 'iosCalendar.restricted',
  writeOnly: 'iosCalendar.writeOnly', fullAccess: 'iosCalendar.fullAccess',
} as const

const failureCode = (cause: unknown) => (cause as { code?: unknown } | null)?.code

function failureMessage(cause: unknown): string {
  const code = failureCode(cause)
  if (code === 'stale_context') return 'iosCalendar.staleContext'
  if (code === 'not_granted') return 'iosCalendar.notGranted'
  if (code === 'os_permission') return 'iosCalendar.osPermission'
  if (code === 'execution_unknown') return 'iosCalendar.executionUnknown'
  if (cause instanceof IOSCalendarPermissionError) return cause.code === 'unavailable' ? 'iosCalendar.unsupported' : 'iosCalendar.invalidStatus'
  return 'iosCalendar.readFailed'
}

function statusText(current: PermissionRead, t: TFunction<'settings'>): string {
  if (current.kind === 'loading') return t('iosCalendar.loading')
  if (current.kind === 'changing') return t(current.operation === 'connect' ? 'iosCalendar.connecting' : 'iosCalendar.disconnecting')
  if (current.kind === 'failed') return t('iosCalendar.unknown')
  if (current.status.calendarConnected) return t(current.status.authorization === 'fullAccess' ? 'iosCalendar.connected' : 'iosCalendar.revoked')
  return t('iosCalendar.disconnected', { authorization: t(STATUS_TEXT[current.status.authorization]) })
}

type Change = { ownerId: string } & (
  | Extract<PermissionRead, { kind: 'changing' | 'failed' }>
  | { kind: 'settled'; message?: string }
)

/** Native owner/category truth is required before displaying or changing a connection. */
export function IOSCalendarPermissionsPanel({ ownerId }: { ownerId: string }) {
  const { t } = useTranslation('settings')
  const reading = useReplica(iosCalendarConnection, [])
  const [change, setChange] = useState<Change | null>(null)
  const [observerFailure, setObserverFailure] = useState<{ ownerId: string; message: string } | null>(null)
  const mutation = useRef<symbol | null>(null)
  const recovery = useRef<AbortController | null>(null)
  const owner = useRef(ownerId)
  owner.current = ownerId
  const current = permissionView()
  const recheck = useCallback(() => {
    // The permission sheet can foreground the App before native finish completes.
    if (mutation.current) return
    setChange(null)
    setObserverFailure(null)
    void iosCalendarConnection.reset()
  }, [])

  async function changeConnection(binding: IOSCalendarSnapshot['binding'], operation: CalendarChangeOperation) {
    if (mutation.current) return
    const request = Symbol('calendar-connection-change')
    const entry = iosCalendarConnection.at()
    const still = () => mutation.current === request && owner.current === ownerId
    mutation.current = request
    setChange({ ownerId, kind: 'changing', operation })
    let recoveryController: AbortController | undefined
    try {
      const status = await client[operation](binding)
      if (!still()) return
      entry.set(status)
      setChange(null)
    } catch (cause) {
      // Do not replay the write after an unknown result. The native store may have saved it before its reply was lost.
      // A lost reply can follow a successful write. Re-read native state.
      if (!still()) return
      try {
        let status: IOSCalendarSnapshot
        try {
          status = await client.read(ownerId)
        } catch (readFailure) {
          // Repeat only the read after activation. Replaying the OS permission request would be a second mutation.
          // EventKit can answer before the sheet restores the foreground guard.
          if (operation !== 'connect' || failureCode(cause) !== 'not_granted' || failureCode(readFailure) !== 'not_granted') throw readFailure
          recovery.current = recoveryController = new AbortController()
          if (!(await waitForCalendarAppActive(recoveryController.signal))) throw readFailure
          if (!still()) return
          status = await client.read(ownerId)
        }
        if (!still()) return
        const denied = status.authorization === 'denied' || status.authorization === 'restricted'
        entry.set(status)
        setChange({ ownerId, kind: 'settled', message: denied && failureCode(cause) === 'not_granted' ? undefined : failureMessage(cause) })
      } catch {
        if (still()) setChange({ ownerId, kind: 'failed', message: failureMessage(cause) })
      }
    } finally {
      recoveryController?.abort()
      if (recovery.current === recoveryController) recovery.current = null
      if (mutation.current === request) mutation.current = null
    }
  }

  // A failed foreground observer means later grant changes go unnoticed: say so, show nothing read after it.
  useEffect(() => {
    let alive = true
    const unsubscribe = platform.subscribeAppForeground(() => { if (alive) recheck() }, cause => {
      if (!alive) return
      recovery.current?.abort()
      mutation.current = null
      setChange(null)
      setObserverFailure({ ownerId, message: failureMessage(cause) })
    })
    return () => { alive = false; mutation.current = null; recovery.current?.abort(); unsubscribe() }
  }, [ownerId, recheck])
  const { detail, message, busy } = calendarPermissionDetails(current)

  return <SettingsGroup title={t('iosCalendar.groupTitle')} presentation="navigation"
    footer={message ? <SettingsNote tone="danger" role="alert">{t(message)}</SettingsNote>
      : detail ? <SettingsNote>{t(detail)}</SettingsNote> : undefined}>
    <SettingsRow title={t('iosCalendar.calendar')} description={t('iosCalendar.description')} stack control={<div className="flex flex-wrap items-center gap-2">
      <span className="gg-settings-row-value" role="status">{statusText(current, t)}</span>
      <div className="flex flex-wrap gap-2">
      {current.kind === 'ready' && <Button size="sm" variant="secondary"
        onClick={() => void changeConnection(current.status.binding, current.status.calendarConnected ? 'disconnect' : 'connect')}>
        {t(current.status.calendarConnected ? 'iosCalendar.disconnect' : 'iosCalendar.connect')}
      </Button>}
      <Button size="sm" variant="secondary" disabled={busy} aria-label={t('iosCalendar.refreshLabel')} onClick={recheck}>{t('iosCalendar.refresh')}</Button>
      </div>
    </div>} />
  </SettingsGroup>

  function permissionView(): PermissionRead {
    const shownChange = change?.ownerId === ownerId ? change : null
    if (shownChange && shownChange.kind !== 'settled') return shownChange
    if (observerFailure?.ownerId === ownerId) return { kind: 'failed', message: observerFailure.message }
    if (reading.state === 'unknown') return { kind: 'loading' }
    if (reading.state === 'error' || reading.error) return { kind: 'failed', message: failureMessage(reading.error) }
    return { kind: 'ready', status: reading.value, message: shownChange?.message }
  }
}

function calendarPermissionDetails(current: PermissionRead) {
  const authorization = current.kind === 'ready' ? current.status.authorization : null
  const detail = authorization === 'writeOnly' ? 'iosCalendar.fullAccessRequired'
    : authorization === 'denied' || authorization === 'restricted' ? 'iosCalendar.enableInSettings'
      : null
  const message = current.kind === 'failed' || current.kind === 'ready' ? current.message : undefined
  const busy = current.kind === 'loading' || current.kind === 'changing'
  return { detail, message, busy }
}
