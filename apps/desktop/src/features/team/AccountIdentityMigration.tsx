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

function shownCredits(value: string): string {
  // Presentation only: do not round a refund up beyond the exact server amount.
  const [whole, fraction = ''] = value.split('.')
  return `${whole}.${fraction.padEnd(2, '0').slice(0, 2)}`
}

export function AccountIdentityMigration({ user }: { user: AuthUser }) {
  const { t } = useTranslation('accountMigration')
  const team = hasTeamAccountMarker(user)
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [status, setStatus] = useState<MigrationStatus | null>(null), [quote, setQuote] = useState<MigrationQuote | null>(null)
  const [destination, setDestination] = useState('new'), [name, setName] = useState(''), [invitation, setInvitation] = useState('')
  const key = useRef(''), alive = useRef(true), cancel = useRef<HTMLButtonElement>(null)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const title = t(team ? 'leave' : 'enter')
  const failure = (cause: unknown) => cause instanceof AccountMigrationError
    ? cause.code === 'migration_model_inflight' ? t('settling')
      : ['unavailable','invalidResponse'].includes(cause.message) ? t(cause.message) : cause.message
    : t('unavailable')
  async function start() {
    if (busy) return
    setOpen(true); setBusy(true); setError(''); setQuote(null); setStatus(null); setDestination('new')
    try {
      const next = await accountMigration.status()
      if (alive.current) setStatus(next)
      if (team && next.can_migrate_back) {
        const nextQuote = await accountMigration.quote({ direction: 'leave' })
        if (alive.current) { key.current = crypto.randomUUID(); setQuote(nextQuote) }
      }
    }
    catch (cause) { if (alive.current) setError(failure(cause)) }
    finally { if (alive.current) setBusy(false) }
  }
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
    setBusy(true); setError('')
    try { const next = await accountMigration.quote(input()); if (alive.current) { key.current = crypto.randomUUID(); setQuote(next) } }
    catch (cause) { if (alive.current) setError(failure(cause)) }
    finally { if (alive.current) setBusy(false) }
  }
  async function commit() {
    if (!quote || busy) return
    setBusy(true); setError('')
    try {
      await sessionCoordinator.migrateIdentity(async actor => {
        const result = await accountMigration.commit(quote, key.current, actor)
        return result.session
      })
      if (alive.current) setOpen(false)
    } catch (cause) { if (alive.current) setError(failure(cause)) }
    finally { if (alive.current) setBusy(false) }
  }
  const canContinue = status && (!team || status.can_migrate_back)
  return <><SettingsGroup presentation="summary"><SettingsRow title={title}
    description={t('summary')}
    control={<Button onClick={() => { void start() }} disabled={busy}>{title}</Button>} />
  </SettingsGroup>{open && <TeamDialog title={title} initialFocus={cancel} onClose={() => { if (!busy || !quote) setOpen(false) }} actions={<>
    <Button ref={cancel} disabled={busy && Boolean(quote)} onClick={() => setOpen(false)}>{t('cancel')}</Button>
    {team ? <Button variant="primary" disabled={busy || !quote} onClick={() => { void commit() }}>{busy ? t('committing') : t('confirmLeave')}</Button>
      : quote ? <><Button disabled={busy} onClick={() => { setQuote(null); setError('') }}>{t('back')}</Button>
      <Button variant="primary" disabled={busy} onClick={() => { void commit() }}>{busy ? t('committing') : t(team ? 'confirmLeave' : 'confirmEnter')}</Button></>
      : <Button variant="primary" disabled={busy || !canContinue || (!team && destination === 'new' && !name.trim()) || (!team && destination === 'invite' && !invitation.trim())}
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
