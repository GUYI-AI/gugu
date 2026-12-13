import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { Field } from '@/components/ui/Field'
import { useBackLayer } from '@/components/ui/sheetStack'
import { formatCredits } from '@/lib/billing/spendingPowerCopy'
import { creditUnits, type CreditDecimal } from '@gugu/core/billing/creditAmount'
import { useTeamApi } from './context'
import { teamRoleLabel } from './copy'
import { TeamApiError } from '../../session/shared/team/errors'
import { capObservationIsConsistent, parseTeamCap, type CapObservationFloor } from './operations'
import { exactTeamCapReceipt, sameTeamCap } from '../../session/shared/team/readers'
import { teamDirectoryPage } from './replicas'
import { TeamCheckbox, TeamDialog } from './TeamPrimitives'
import type { TeamCapActor, TeamCapResult, TeamDirectoryUsageMember, TeamMonthScope } from '../../session/shared/team/types'

export type SeatPageArgs = [team: string, revision: number, role: TeamCapActor['role'], search: string, cursor: string | null]
export type SeatCapTarget = { row: TeamDirectoryUsageMember; scope: TeamMonthScope; page: SeatPageArgs; locator: string }
type Outcome = { kind: 'save'; cap: CreditDecimal | null; revision: number }
  | { kind: 'unknown' | 'conflict' | 'unavailable' }
type Observation = { kind: 'matching' | 'advanced' | 'observed'; row: TeamDirectoryUsageMember }
type Check = Observation | { kind: 'none' | 'pending' }

function parsedCap(amount: string, unlimited: boolean) {
  try { return { ok: true, value: parseTeamCap(amount, unlimited) } as const }
  catch { return { ok: false } as const }
}
function saved(result: TeamCapResult): Outcome {
  return { kind: 'save', cap: result.cap_credits, revision: result.revision }
}
function sameSeat(current: TeamDirectoryUsageMember, initial: TeamDirectoryUsageMember) {
  return current.id === initial.id && current.identity_id === initial.identity_id
    && current.membership_revision === initial.membership_revision && current.role === initial.role
}
function classify(outcome: Outcome, row: TeamDirectoryUsageMember): Check {
  if (outcome.kind !== 'save') return { kind: 'observed', row }
  if (row.cap_revision > outcome.revision) return { kind: 'advanced', row }
  if (row.cap_revision === outcome.revision && sameTeamCap(row.cap_credits, outcome.cap)) return { kind: 'matching', row }
  return { kind: 'none' }
}
function lostScope(error: unknown) {
  return error instanceof TeamApiError && ['cap_actor_changed', 'team_identity_required', 'membership_disabled'].includes(error.code)
}
function failedOutcome(error: unknown): Outcome {
  if (error instanceof TeamApiError && error.code === 'version_conflict' && error.status === 409) return { kind: 'conflict' }
  if (error instanceof TeamApiError && error.code === 'billing_disabled') return { kind: 'unavailable' }
  return { kind: 'unknown' }
}

export function TeamSeatCapDialog({ target, actor, onAttempt, onReceipt, onChecked, onClose, onScopeLost, finalFocus }: {
  target: SeatCapTarget; actor: TeamCapActor; onAttempt: () => void; onChecked: (check: CapObservationFloor) => void
  onReceipt: (receipt: { cap: CreditDecimal | null; revision: number }) => void; onClose: () => void; onScopeLost: () => void; finalFocus: () => HTMLElement | null
}) {
  const { t, i18n } = useTranslation('team'), api = useTeamApi()
  const row = target.row
  const [unlimited, setUnlimited] = useState(row.cap_credits === null), [amount, setAmount] = useState(row.cap_credits ?? '')
  const [busy, setBusy] = useState(false), [invalid, setInvalid] = useState(false)
  const [outcome, setOutcome] = useState<Outcome | null>(null), [check, setCheck] = useState<Check>({ kind: 'none' })
  const input = useRef<HTMLInputElement>(null), noCap = useRef<HTMLButtonElement>(null), resultHeading = useRef<HTMLHeadingElement>(null)
  const command = useRef<AbortController | null>(null), checkId = useRef({ value: 0 }), mounted = useRef(false), sending = useRef(false), checkingPolicy = useRef(false)
  const latest = useRef<TeamDirectoryUsageMember | undefined>(undefined)
  const lost = useRef(onScopeLost), checked = useRef(onChecked)
  lost.current = onScopeLost
  checked.current = onChecked

  useLayoutEffect(() => {
    mounted.current = true
    const generation = checkId.current
    return () => { mounted.current = false; command.current?.abort(); generation.value++ }
  }, [])
  useLayoutEffect(() => { if (outcome) resultHeading.current?.focus() }, [outcome])
  useEffect(() => teamDirectoryPage.subscribe(target.page, entry => {
    if (entry.fetching) {
      setCheck(current => current.kind === 'matching' || current.kind === 'advanced' || current.kind === 'observed' ? { kind: 'none' } : current)
      return
    }
    if (entry.reading.state !== 'value' || entry.reading.previous || entry.reading.error) return
    const observed = entry.reading.value.members.find(member => member.id === row.id)
    if (!observed) { setCheck(current => current.kind === 'pending' ? current : { kind: 'none' }); return }
    if (!sameSeat(observed, row)) { lost.current(); return }
    latest.current = observed
    setCheck(current => 'row' in current && (current.row.cap_revision !== observed.cap_revision
      || !sameTeamCap(current.row.cap_credits, observed.cap_credits)) ? { kind: 'none' } : current)
  }), [row, target.page])
  useEffect(() => {
    if (check.kind !== 'matching') return
    const timer = window.setTimeout(() => setCheck(current => current === check ? { kind: 'none' } : current), 30_000)
    return () => window.clearTimeout(timer)
  }, [check])

  const proposed = parsedCap(amount, unlimited)
  const unchanged = proposed.ok && sameTeamCap(row.cap_credits, proposed.value)
  const close = () => { if (!sending.current) onClose() }
  useBackLayer(close)

  async function checkPolicy(resolution: Outcome) {
    if (checkingPolicy.current) return
    checkingPolicy.current = true
    const ticket = ++checkId.current.value
    setCheck({ kind: 'pending' })
    try {
      const exact = await teamDirectoryPage.reread(...target.page)
      if (!mounted.current || checkId.current.value !== ticket) return
      const current = exact.members.find(member => member.id === row.id)
      if (!current) { setCheck({ kind: 'none' }); return }
      if (!sameSeat(current, row)) { lost.current(); return }
      const seen = latest.current
      if (teamDirectoryPage.isFetching(...target.page) || (seen && (seen.cap_revision > current.cap_revision
        || (seen.cap_revision === current.cap_revision && !sameTeamCap(seen.cap_credits, current.cap_credits))))) {
        setCheck({ kind: 'none' })
        return
      }
      const minimum = resolution.kind === 'save' ? resolution : { revision: row.cap_revision, cap: row.cap_credits }
      const next = capObservationIsConsistent(minimum, current) ? classify(resolution, current) : { kind: 'none' } as const
      if (next.kind !== 'none') checked.current({ revision: current.cap_revision, cap: current.cap_credits })
      setCheck(next)
    } catch (error) {
      if (!mounted.current || checkId.current.value !== ticket) return
      if (lostScope(error)) lost.current()
      else setCheck({ kind: 'none' })
    } finally {
      if (checkId.current.value === ticket) checkingPolicy.current = false
    }
  }

  async function save() {
    if (command.current || unchanged) return
    if (!proposed.ok) { setInvalid(true); return }
    const seen = latest.current
    if (seen && (seen.cap_revision !== row.cap_revision || !sameTeamCap(seen.cap_credits, row.cap_credits))) {
      const conflict = { kind: 'conflict' } as const
      setOutcome(conflict)
      void checkPolicy(conflict)
      return
    }
    const attempt = new AbortController()
    command.current = attempt
    sending.current = true
    const edit = { member_id: row.id, expected_revision: row.cap_revision, cap_credits: proposed.value }
    setBusy(true)
    setInvalid(false)
    onAttempt()
    let resolution: Outcome
    try {
      const receipt = exactTeamCapReceipt(edit, (await api.setCaps([edit], crypto.randomUUID(), { actor, signal: attempt.signal })).members)
      resolution = receipt ? saved(receipt) : { kind: 'unknown' }
    } catch (error) {
      if (!mounted.current) return
      if (lostScope(error)) { lost.current(); return }
      resolution = failedOutcome(error)
    }
    if (!mounted.current) return
    sending.current = false
    setBusy(false)
    setOutcome(resolution)
    if (resolution.kind === 'save') onReceipt(resolution)
    if (resolution.kind !== 'unavailable') void checkPolicy(resolution)
  }

  const month = new Intl.DateTimeFormat(i18n.resolvedLanguage, { month: 'long', year: 'numeric', timeZone: 'Asia/Shanghai' })
    .format(new Date(target.scope.starts_at))
  const capText = (cap: CreditDecimal | null) => cap === null ? t('noCapSetting') : t('capExactCredits', { amount: cap })
  const atUsage = proposed.ok && proposed.value !== null && creditUnits(proposed.value) <= creditUnits(row.used_credits)
  return <TeamDialog title={t('setCapFor', { name: row.name })} busy={busy} onClose={close}
    initialFocus={row.cap_credits === null ? noCap : input} finalFocus={finalFocus} actions={outcome ? <>
      {outcome.kind !== 'unavailable' && <Button onClick={() => { void checkPolicy(outcome) }} aria-disabled={check.kind === 'pending'} aria-busy={check.kind === 'pending'}>{t('capCheck')}</Button>}
      <Button onClick={close}>{t('close')}</Button>
    </> : <>
      <Button disabled={busy} onClick={close}>{t('cancel')}</Button>
      <Button variant="primary" disabled={unchanged} aria-disabled={busy || unchanged} aria-busy={busy}
        onClick={() => { void save() }}>{t(busy ? 'capSaving' : 'save')}</Button>
    </>}>
    <p>{teamRoleLabel(row.role, t)} · {target.locator}</p>
    {outcome ? <CapOutcomeDetails outcome={outcome} check={check} heading={resultHeading} /> : <>
      <p>{t('capAlready', { cap: capText(row.cap_credits) })}</p>
      <p>{t('capRecordedUse', { month, credits: formatCredits(row.used_credits) })}</p>
      <p>{t('capContinues')}</p>
      <div className="gg-team-checkbox-label"><TeamCheckbox checked={unlimited} onChange={value => { setUnlimited(value); setInvalid(false) }}
        label={t('noCapSetting')} disabled={busy} buttonRef={noCap} /><span>{t('noCapSetting')}</span></div>
      <Field.Root disabled={busy || unlimited}><Field.Label>{t('capAmount')}</Field.Label>
        <Field.Input ref={input} inputMode="decimal" value={amount} onChange={event => { setAmount(event.target.value); setInvalid(false) }}
          disabled={busy || unlimited} />
        <Field.Description>{t('capAccountingHint')}</Field.Description>
      </Field.Root>
      {unchanged && <p>{t('capNoChange')}</p>}
      {atUsage && <p>{t('capAtRecordedUse', { month })}</p>}
      {invalid && <p role="alert" className="gg-team-error">{t('capNotSent')}</p>}
    </>}
  </TeamDialog>
}


function CapOutcomeDetails({ outcome, check, heading }: {
  outcome: Outcome; check: Check; heading: RefObject<HTMLHeadingElement | null>
}) {
  const { t } = useTranslation('team')
  const capText = (cap: CreditDecimal | null) => cap === null ? t('noCapSetting') : t('capExactCredits', { amount: cap })
  return <>
      <h3 ref={heading} tabIndex={-1}>{t(outcome.kind === 'save' ? 'capReceiptSaved'
        : outcome.kind === 'conflict' ? 'capNotSaved' : outcome.kind === 'unavailable' ? 'capUnavailable' : 'capUnknown')}</h3>
      {outcome.kind === 'save' && <p>{t('capReceipt', { cap: capText(outcome.cap), revision: outcome.revision })}</p>}
      {outcome.kind === 'unknown' && <p>{t('capUnknownHint')}</p>}
      {outcome.kind === 'conflict' && <p>{t('capConflictHint')}</p>}
      {outcome.kind !== 'unavailable' && <div role="status">
        {check.kind === 'pending' ? t('capChecking')
          : check.kind === 'matching' ? t('capMatches')
            : check.kind === 'advanced' ? t('capChangedAgain', { cap: capText(check.row.cap_credits), revision: check.row.cap_revision })
              : check.kind === 'observed' ? t(outcome.kind === 'conflict' ? 'capObservedAfterConflict' : 'capObserved', { cap: capText(check.row.cap_credits), revision: check.row.cap_revision })
                : t(outcome.kind === 'save' ? 'capSavedUnverified' : 'capNotVerified')}
      </div>}
  </>
}
