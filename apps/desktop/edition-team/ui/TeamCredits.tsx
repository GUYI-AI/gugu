import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@gugu/edition-api/components/ui/Button'
import { Pencil } from '@gugu/edition-api/lib/icons'
import { Field } from '@gugu/edition-api/components/ui/Field'
import { formatCredits } from '@gugu/edition-api/lib/billing/spendingPowerCopy'
import { useTeamApi, useTeamSession } from './context'
import { teamErrorCopy } from './copy'
import { TeamCheckbox, TeamDialog } from './TeamPrimitives'
import { parseTeamCap, useTeamCommandKey } from './operations'
import { TeamApiError } from '../domain/errors'
import type { TeamFilteredCapChange, TeamMemberUsage } from '../domain/types'

export type CapTarget = TeamMemberUsage & { name: string }

type ExplicitCap = { targets: CapTarget[]; filtered?: never }
type FilteredCap = { targets?: never; filtered: Omit<TeamFilteredCapChange, 'cap_credits'> }

function CapDescription({ target, targets, filtered, panel, count }: {
  target?: CapTarget; targets?: CapTarget[]; filtered?: FilteredCap['filtered']; panel: boolean; count: number
}) {
  const { t } = useTranslation('team')
  if (target) return <p>{t('capCurrent', { name: target.name, credits: formatCredits(target.used_credits) })}</p>
  if (filtered) return <p>{t('filteredCapHint', { count })}</p>
  return <p>{panel ? targets!.map(item => item.name).join(t('nameSeparator')) : t('capBulkHint', { count })}</p>
}

export function CapDialog({ targets, filtered, onClose, onSaved, panel = false, onConflict }: (ExplicitCap | FilteredCap) & {
  onClose: () => void; onSaved: () => Promise<void>; panel?: boolean; onConflict?: () => Promise<void>
}) {
  const { t } = useTranslation('team'), api = useTeamApi(), key = useTeamCommandKey(), session = useTeamSession()
  const target = targets?.length === 1 ? targets[0] : undefined
  const count = filtered?.expected_count ?? targets!.length
  const initial = target ? target.cap_credits : panel ? '800' : null
  const [unlimited, setUnlimited] = useState(initial === null), [amount, setAmount] = useState(initial ?? '')
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [stale, setStale] = useState(false)
  const submitting = useRef(false)
  async function save() {
    if (submitting.current) return
    if (targets && targets.length > 100) { setError(t('bulkTooMany')); return }
    let cap
    try { cap = parseTeamCap(amount, unlimited) } catch { setError(t('capInvalid')); return }
    submitting.current = true; setBusy(true); setError('')
    try {
      if (filtered) {
        const body = { ...filtered, cap_credits: cap }
        const receipt = await api.setCapsFiltered(body, key(body))
        if (receipt.team_id !== session.context?.team_id) throw new TeamApiError('team_identity_required')
      } else {
        const members = targets!.map(item => ({ member_id: item.member_id, cap_credits: cap, expected_revision: item.cap_revision }))
        await api.setCaps(members, key(members))
      }
      await onSaved(); onClose()
    } catch (cause) {
      setError(teamErrorCopy(cause, t))
      if (cause instanceof TeamApiError && (cause.code === 'version_conflict' || cause.code === 'workspace_selection_changed')) {
        setStale(true); await (onConflict ?? onSaved)()
      }
    } finally { submitting.current = false; setBusy(false) }
  }
  const title = panel ? (target ? t('panelCapFor', { name: target.name }) : t('panelCapsTitle', { count }))
    : (target ? t('setCapFor', { name: target.name }) : t('bulkCap'))
  return <TeamDialog title={title} className={panel ? 'gg-team-roster-cap-dialog' : undefined}
    onClose={() => { if (!busy) onClose() }} actions={<>
      <Button disabled={busy} onClick={onClose}>{t('cancel')}</Button>
      {!stale && <Button variant="primary" disabled={busy} onClick={() => { void save() }}>{t('save')}</Button>}
    </>}>
    <CapDescription target={target} targets={targets} filtered={filtered} panel={panel} count={count} />
    <div className="gg-team-cap-fields" data-panel={panel || undefined}>
      <div className="gg-team-checkbox-label"><TeamCheckbox checked={unlimited} onChange={setUnlimited} label={t('noCapSetting')} disabled={busy} /><span>{t('noCapSetting')}</span></div>
      <Field.Root disabled={busy || unlimited}><Field.Label>{t('capAmount')}</Field.Label>
        <Field.Input inputMode="decimal" value={panel && unlimited ? '' : amount} onChange={event => setAmount(event.target.value)} disabled={busy || unlimited} />
        {!panel && <Field.Description>{t('capHint')}</Field.Description>}</Field.Root>
    </div>
    {error && <p role="alert" className="gg-team-error">{error}</p>}
  </TeamDialog>
}

/** The drawer edits the existing cap command in place; no second cap API or conversion. */
export function InlineCap({ target, onSaved, panel = false }: { target: CapTarget; onSaved: () => Promise<void>; panel?: boolean }) {
  const { t } = useTranslation('team'), api = useTeamApi(), key = useTeamCommandKey()
  const [editing, setEditing] = useState(false), [amount, setAmount] = useState(target.cap_credits ?? '')
  const [unlimited, setUnlimited] = useState(target.cap_credits === null), [busy, setBusy] = useState(false), [error, setError] = useState('')
  async function save() {
    if (busy) return
    let cap
    try { cap = parseTeamCap(amount, unlimited) } catch { setError(t('capInvalid')); return }
    const members = [{ member_id: target.member_id, cap_credits: cap, expected_revision: target.cap_revision }]
    setBusy(true); setError('')
    try { await api.setCaps(members, key(members)); await onSaved(); setEditing(false) }
    catch (cause) { setError(teamErrorCopy(cause, t)); if (cause instanceof TeamApiError && cause.code === 'version_conflict') { setEditing(false); await onSaved() } }
    finally { setBusy(false) }
  }
  return <div className="gg-team-inline-cap" data-panel={panel || undefined}><div className="gg-team-value-row">{!panel && <span>{t('capAmount')}</span>}
    {!editing && <Button variant="ghost" aria-label={panel ? t('setCap') : undefined} onClick={() => { setAmount(target.cap_credits ?? ''); setUnlimited(target.cap_credits === null); setError(''); setEditing(true) }}>{target.cap_credits === null ? t(panel ? 'rosterUncapped' : 'usedUncapped') : formatCredits(target.cap_credits)}{panel && <Pencil size={13} aria-hidden />}</Button>}
    </div>{editing && <form onSubmit={event => { event.preventDefault(); void save() }}>
      <Field.Root><Field.Label>{t('capAmount')}</Field.Label><Field.Input autoFocus inputMode="decimal" value={amount} disabled={busy || unlimited} onChange={event => setAmount(event.target.value)} /></Field.Root>
      <div className="gg-team-checkbox-label"><TeamCheckbox checked={unlimited} onChange={setUnlimited} label={t('noCapSetting')} disabled={busy} /><span>{t('noCapSetting')}</span></div>
      <div><Button type="button" disabled={busy} onClick={() => setEditing(false)}>{t('cancel')}</Button><Button type="submit" variant="primary" disabled={busy}>{t('save')}</Button></div>
    </form>}{error && <p role="alert" className="gg-team-error">{error}</p>}
  </div>
}
