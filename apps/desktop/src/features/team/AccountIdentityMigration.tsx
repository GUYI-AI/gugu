import { useTranslation } from 'react-i18next'
import './accountMigrationCatalog'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Field } from '@/components/ui/Field'
import { SettingsGroup, SettingsRow } from '@/components/settings/SettingsPrimitives'
import { sessionCoordinator } from '@/lib/sessionCoordinator'
import { hasTeamAccountMarker } from './accountKind'
import { TeamDialog } from './TeamPrimitives'
import { AccountMigrationError, accountMigration, type MigrationQuote, type MigrationStatus } from './accountMigration'
import type { AuthUser } from '@/store/auth'
import { formatDate } from '@/i18n'
import { platform } from '@/platform'
import { machineRpc } from '@/components/session-watch/sessionpage-rpc'
import { migrationRemainingBlockers, migrationStopTargets, stopMigrationAgents, type MigrationStopResult } from './stopMigrationAgents'
import type { MigrationBlockers } from './accountMigration'
import { useDevicesStore } from '@/store/devicesContext'

// Do not animate readiness: a hidden window can pause an opacity transition at
// its disabled value. Keep the shared primary colors and other transitions.
const primaryTransition = '!transition-[background-color,background-image,border-color,color,box-shadow]'

function shownCredits(value: string): string {
  // Presentation only: do not round a refund up beyond the exact server amount.
  const [whole, fraction = ''] = value.split('.')
  return `${whole}.${fraction.padEnd(2, '0').slice(0, 2)}`
}

export function AccountIdentityMigration({ user }: { user: AuthUser }) {
  const { t } = useTranslation('accountMigration')
  const { devices, phones } = useDevicesStore()
  // Match Settings → Devices, including a rename while this dialog is open.
  // The server-provided name remains useful for a device no longer in that list.
  const deviceName = (id: string | null, fallback: string | null) =>
    [...devices, ...(phones ?? [])].find(device => device.device_id === id)?.label ?? fallback ?? t('unknownDevice')
  const team = hasTeamAccountMarker(user)
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [status, setStatus] = useState<MigrationStatus | null>(null), [quote, setQuote] = useState<MigrationQuote | null>(null)
  const [destination, setDestination] = useState('new'), [name, setName] = useState(''), [invitation, setInvitation] = useState('')
  const [blockers, setBlockers] = useState<MigrationBlockers | null>(null)
  const [localDevice, setLocalDevice] = useState<string | null>(null)
  const [blocked, setBlocked] = useState(false), [stopping, setStopping] = useState(false), [migrating, setMigrating] = useState(false)
  const [stopResults, setStopResults] = useState<MigrationStopResult[]>([])
  const key = useRef(''), alive = useRef(true), cancel = useRef<HTMLButtonElement>(null), run = useRef(0)
  const owner = useRef({ id: '', generation: '' }), refreshQuote = useRef(false)
  function sameOwner() {
    const session = sessionCoordinator.getSnapshot().session
    return session?.user.id === owner.current.id && String(session.user.app_metadata.gugu_identity_generation ?? 0) === owner.current.generation
  }
  const current = (stamp: number) => alive.current && stamp === run.current && sameOwner()
  const targets = blockers ? migrationStopTargets(blockers, localDevice) : []
  const remaining = blockers ? migrationRemainingBlockers(blockers, localDevice) : []
  const otherDevices = localDevice ? blockers?.devices.filter(device => device.device_id !== localDevice) ?? [] : []
  const stopFailed = stopResults.filter(result => !result.stopped)
  const stopRequested = (ticket: MigrationBlockers['tickets'][number]) => stopResults.some(result => result.stopped
    && result.target.device_id === ticket.device_id && result.target.agent_id === ticket.agent_id)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const title = t(team ? 'leave' : 'enter')
  const failure = (cause: unknown) => cause instanceof AccountMigrationError
    ? ['unavailable','invalidResponse'].includes(cause.message) ? t(cause.message) : cause.message
    : t('unavailable')
  async function start() {
    if (busy) return
    const session = sessionCoordinator.getSnapshot().session
    if (!session || session.user.id !== user.id) return
    owner.current = { id: user.id, generation: String(session.user.app_metadata.gugu_identity_generation ?? 0) }
    const stamp = ++run.current
    refreshQuote.current = false
    setOpen(true); setBusy(true); setError(''); setQuote(null); setStatus(null); setDestination('new')
    setBlockers(null); setBlocked(false); setStopResults([]); setLocalDevice(null)
    try {
      const [next, reading, self] = await Promise.all([
        accountMigration.status(), accountMigration.blockers(user.id), platform.getLocalDeviceSelfSnapshot?.() ?? null,
      ])
      if (!current(stamp)) return
      if (reading.generation !== owner.current.generation) throw new AccountMigrationError('invalidResponse')
      setStatus(next); setBlockers(reading); setLocalDevice(self?.device_id ?? null)
      if (team && next.can_migrate_back) {
        const nextQuote = await accountMigration.quote({ direction: 'leave' })
        if (current(stamp)) { key.current = crypto.randomUUID(); setQuote(nextQuote) }
      }
    }
    catch (cause) { if (current(stamp)) setError(failure(cause)) }
    finally { if (alive.current && stamp === run.current) setBusy(false) }
  }
  function close() { run.current += 1; setOpen(false); setBusy(false) }
  function input() {
    if (team) return { direction: 'leave' }
    if (destination === 'new') return { direction: 'enter', name: name.trim() }
    if (destination === 'invite') {
      let token = invitation.trim()
      try { token = new URL(token).searchParams.get('token') ?? token } catch { /* raw invitation token */ }
      return { direction: 'enter', invitation_token: token }
    }
    return { direction: 'enter', previous_round: destination }
  }
  async function preview() {
    if (busy) return
    const stamp = run.current
    setBusy(true); setError('')
    try { const next = await accountMigration.quote(input()); if (current(stamp)) { key.current = crypto.randomUUID(); setQuote(next) } }
    catch (cause) { if (current(stamp)) setError(failure(cause)) }
    finally { if (alive.current && stamp === run.current) setBusy(false) }
  }
  async function readBlockers(stamp: number) {
    const reading = await accountMigration.blockers(owner.current.id)
    if (!current(stamp)) return null
    if (reading.generation !== owner.current.generation) throw new AccountMigrationError('invalidResponse')
    setBlockers(reading)
    return reading
  }
  async function check() {
    if (busy) return
    const stamp = run.current
    setBusy(true); setError('')
    try {
      const reading = await readBlockers(stamp)
      if (reading) setStopResults([])
      if (reading && (refreshQuote.current || quote) && !migrationRemainingBlockers(reading, localDevice).length) {
        const next = await accountMigration.quote(input())
        if (current(stamp)) { key.current = crypto.randomUUID(); setQuote(next); refreshQuote.current = false }
      }
    } catch (cause) { if (current(stamp)) setError(failure(cause)) }
    finally { if (alive.current && stamp === run.current) setBusy(false) }
  }
  async function stopOthers() {
    if (busy || !targets.length) return
    const stamp = run.current
    setBusy(true); setStopping(true); setBlocked(true); setError(''); setStopResults([])
    refreshQuote.current = refreshQuote.current || Boolean(quote)
    setQuote(null)
    try {
      const results = await stopMigrationAgents(targets, {
        isCurrentOwner: () => current(stamp),
        resolve: (device, agent) => machineRpc(device).sessionTimeline.sessionOfAgent(agent),
        stop: (device, session) => machineRpc(device).sessions.lifeStop(session),
      })
      if (!current(stamp)) return
      setStopResults(results)
      const reading = await readBlockers(stamp)
      if (reading && !migrationRemainingBlockers(reading, localDevice).length && refreshQuote.current) {
        const next = await accountMigration.quote(input())
        if (current(stamp)) { key.current = crypto.randomUUID(); setQuote(next); refreshQuote.current = false }
      }
    } catch (cause) { if (current(stamp)) setError(failure(cause)) }
    finally { if (alive.current && stamp === run.current) { setBusy(false); setStopping(false) } }
  }
  async function commit() {
    if (!quote || busy || remaining.length || !blockers) return
    const stamp = run.current
    setBusy(true); setMigrating(true); setError('')
    try {
      await sessionCoordinator.migrateIdentity(async actor => {
        const result = await accountMigration.commit(quote, key.current, actor)
        return result.session
      })
      if (alive.current) close()
    } catch (cause) {
      if (current(stamp)) {
        if (cause instanceof AccountMigrationError && cause.code === 'migration_model_inflight') {
          setBlocked(true)
          refreshQuote.current = true
          setQuote(null)
          try { await readBlockers(stamp) } catch (readError) { if (current(stamp)) setError(failure(readError)) }
        } else setError(failure(cause))
      }
    } finally { if (alive.current) { setBusy(false); setMigrating(false) } }
  }
  const canContinue = status && blockers && (!team || status.can_migrate_back)
  return <><SettingsGroup presentation="summary"><SettingsRow title={title}
    description={t('summary')}
    control={<Button onClick={() => { void start() }} disabled={busy}>{title}</Button>} />
  </SettingsGroup>{open && <TeamDialog title={title} initialFocus={cancel} onClose={() => { if (!stopping && !migrating) close() }} actions={<>
    <Button ref={cancel} disabled={stopping || migrating} onClick={close}>{t('cancel')}</Button>
    {team ? <Button variant="primary" className={primaryTransition} disabled={busy || !quote || !blockers || remaining.length > 0} onClick={() => { void commit() }}>{busy ? t(stopping ? 'stopping' : migrating ? 'committing' : 'loading') : t('confirmLeave')}</Button>
      : quote ? <><Button disabled={busy} onClick={() => { setQuote(null); setError('') }}>{t('back')}</Button>
      <Button variant="primary" className={primaryTransition} disabled={busy || remaining.length > 0} onClick={() => { void commit() }}>{busy ? t(stopping ? 'stopping' : migrating ? 'committing' : 'loading') : t(team ? 'confirmLeave' : 'confirmEnter')}</Button></>
      : <Button variant="primary" className={primaryTransition} disabled={busy || !canContinue || (!team && destination === 'new' && !name.trim()) || (!team && destination === 'invite' && !invitation.trim())}
        onClick={() => { void preview() }}>{t(busy ? 'loading' : 'preview')}</Button>}
  </>}>
    {team ? <>
      {quote && <p>{quote.membership?.subscription_expires_at
        ? t('returnSummary', { credits: shownCredits(quote.personal_credits), date: formatDate(quote.membership.subscription_expires_at, { month: 'long', day: 'numeric' }) })
        : t('returnWithoutMembership', { credits: shownCredits(quote.personal_credits) })}</p>}
      <p>{t('retainedShort')}</p>
      <p>{t('sessionsShort')}</p>
    </> : <><p>{t('retained')}</p>
    <p>{t('membership')}</p>
    <p>{t('credits')}</p>
    <p>{t('sessions')}</p></>}
    {otherDevices.length > 0 && <p>{t('reloginDevices', { devices: otherDevices.map(device => deviceName(device.device_id, device.device_name)).join('、') })}</p>}
    {(remaining.length > 0 || blocked) && <div role="status" aria-live="polite" className="gg-team-migration-blockers">
      <p>{remaining.some(ticket => ticket.state === 'active' && !stopRequested(ticket)) ? t('activeElsewhere')
        : remaining.some(ticket => ticket.state === 'active') ? t('stopPending') : remaining.length ? t('settling') : t('readyAgain')}</p>
      {remaining.length > 0 && <ul className="gg-team-migration-agents">{remaining.map(ticket => <li key={ticket.ticket_id}>
        <strong>{ticket.agent_name ?? t('unknownAgent')}</strong>
        <span>{deviceName(ticket.device_id, ticket.device_name)}，{t(ticket.state === 'active' ? stopRequested(ticket) ? 'stopRequested' : 'notStopped' : 'awaitingSettlement')}</span>
      </li>)}</ul>}
      {targets.length > 0 && <p>{t('stopWarning')}</p>}
      {!localDevice && remaining.length > 0 && <p>{t('identifyLocal')}</p>}
      {stopFailed.map(({ target }) => <p key={`${target.device_id}/${target.agent_id}`} role="alert" className="gg-team-error">{t('stopFailed', { device: deviceName(target.device_id, target.device_name), agent: target.agent_name ?? target.agent_id })}</p>)}
      <div className="gg-team-migration-blocker-actions">
        {targets.length > 0 && <Button disabled={busy} onClick={() => { void stopOthers() }}>{t(stopping ? 'stopping' : 'stopOthers')}</Button>}
        <Button disabled={busy} onClick={() => { void check() }}>{t('checkSettlement')}</Button>
      </div>
    </div>}
    {!team && !quote && status && <>
      <Field.Root><Field.Label>{t('destination')}</Field.Label><select aria-label={t('destination')} className="gg-team-native-select" value={destination} disabled={busy}
        onChange={event => setDestination(event.target.value)}>
        <option value="new">{t('newTeam')}</option>
        {status.previous_teams.map(team => <option key={team.round_id} value={team.round_id}>{t('resume', { name: team.team_name })}</option>)}
        <option value="invite">{t('invitation')}</option>
      </select></Field.Root>
      {destination === 'new' && <Field.Root><Field.Label>{t('name')}</Field.Label><Field.Input value={name} maxLength={100} disabled={busy} onChange={e => setName(e.target.value)} /></Field.Root>}
      {destination === 'invite' && <Field.Root><Field.Label>{t('link')}</Field.Label><Field.Input value={invitation} disabled={busy} onChange={e => setInvitation(e.target.value)} /></Field.Root>}
    </>}
    {team && status && !status.can_migrate_back && <p role="status">{t('noOriginal')}</p>}
    {quote && !team && <div role="status">
      <p>{t(quote.direction === 'enter' ? 'enterAmount' : 'leaveAmount', { credits: quote.personal_credits, amount: quote.direction === 'enter' ? quote.team_cny : quote.refundable_cny })}</p>
      <p>{quote.membership?.subscription_expires_at ? t('expiry', { date: formatDate(quote.membership.subscription_expires_at, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) }) : t('noMembership')}</p>
    </div>}
    {error && <p role="alert" className="gg-team-error">{error}</p>}
  </TeamDialog>}</>
}
