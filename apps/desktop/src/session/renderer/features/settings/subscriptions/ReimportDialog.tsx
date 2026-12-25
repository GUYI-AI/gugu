import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AgentHomeDiff } from '@gugu/session-core/workspace-server/agent-config'
import { Button } from '@/components/ui/Button'
import { messageForUser } from '@/lib/userFacingError'
import { Checkbox } from '@renderer/lib/ui/checkbox'
import { DialogContentArea, DialogFooter, DialogHeader, DialogTitle } from '@renderer/lib/ui/dialog'
import { getAgentConfigRuntimeClient } from '@renderer/lib/agent-config/runtime-client'
import { errorText } from './subscription-queries'

const SELECTABLE = ['userChanged', 'userAdded', 'bothChanged']
/** Nothing to pick: the words fade, the box stays visible as a filled one. */
const OFF_BOX = 'bg-foreground/10'

export function ReimportDialog({ providerId, machine, diff, titleId, onClose, onSuccess }: {
  providerId: string; machine: string | null; diff: AgentHomeDiff; titleId?: string; onClose: () => void; onSuccess: () => void
}) {
  const { t } = useTranslation('main')
  const [picked, setPicked] = useState(() => new Set(diff.entries
    .filter((entry) => (providerId !== 'qwen' || entry.group !== 'hooks') && ['userChanged', 'userAdded'].includes(entry.state))
    .map((entry) => entry.id)))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const apply = async () => {
    setBusy(true); setError(null)
    try {
      const client = await getAgentConfigRuntimeClient(machine)
      const result = await client.reimportAgentHome({ providerId, decisions: diff.entries.filter((entry) => picked.has(entry.id)).map(({ id, revision }) => ({ id, revision })) })
      if (!result.success) throw new Error(errorText(result.error))
      if (result.data.issues.some((issue) => !['sensitive', 'database'].includes(issue.reason))) {
        throw new Error(result.data.issues.filter((issue) => !['sensitive', 'database'].includes(issue.reason))
          .map((issue) => `${issue.path}: ${t(`agentHome.issue.${issue.reason}`)}`).join('\n'))
      }
      onSuccess()
    } catch (error) { setError(messageForUser(error)) }
    finally { setBusy(false) }
  }
  // Files that are the same on both sides ask nothing; listing them buries the ones that do.
  const listed = diff.entries.filter((entry) => entry.state !== 'unchanged')
  const own = (group: string) => diff.entries.filter((entry) => entry.group === group && SELECTABLE.includes(entry.state))
  const pickAll = (ids: string[], on: boolean) => setPicked((current) => {
    const next = new Set(current)
    for (const id of ids) { if (on) next.add(id); else next.delete(id) }
    return next
  })
  const issues = diff.issues.filter((issue) => !['sensitive', 'database'].includes(issue.reason))
  return <div className="flex min-h-0 flex-col" data-testid="agent-home-reimport-dialog">
      <DialogHeader><DialogTitle id={titleId}>{t('agentHome.reimportTitle')}</DialogTitle></DialogHeader>
      <DialogContentArea className="gap-4">
        {!listed.length && <p>{t('agentHome.states.unchanged')}</p>}
        {[...new Set(listed.map((entry) => entry.group))].map((group) => {
          const entries = own(group), on = entries.filter((entry) => picked.has(entry.id)).length
          return <fieldset key={group}>
            <legend className="font-medium"><label className="flex items-center gap-2">
              <Checkbox className={entries.length ? undefined : OFF_BOX} disabled={busy || !entries.length} checked={entries.length > 0 && on === entries.length} indeterminate={on > 0 && on < entries.length}
                onCheckedChange={(checked) => pickAll(entries.map((entry) => entry.id), checked)} />
              <span className={entries.length ? undefined : 'opacity-50'}>{t(`agentHome.groups.${group}`)}</span></label></legend>
            {listed.filter((entry) => entry.group === group).map((entry) =>
              <label key={entry.id} className="ms-6 mt-2 flex items-start gap-2">
                <Checkbox className={`mt-0.5 ${SELECTABLE.includes(entry.state) ? '' : OFF_BOX}`} disabled={busy || !SELECTABLE.includes(entry.state)} checked={picked.has(entry.id)}
                  onCheckedChange={(checked) => pickAll([entry.id], checked)} />
                <span><span className="block break-all">{entry.path}</span><span data-slot="field-description" className="block text-xs text-foreground-muted">
                  {entry.uncertain ? t('agentHome.uncertain') : t(`agentHome.states.${entry.state}`)}
                </span></span>
              </label>)}
          </fieldset>
        })}
        <div data-slot="field-description" className="flex flex-col gap-1 text-xs text-foreground-muted">
          <p>{t('agentHome.loginNotSynced')}</p>
          {issues.map((issue) => <p key={issue.path} className="flex flex-wrap gap-x-2"><span className="break-all">{issue.path}</span><span>{t(`agentHome.issue.${issue.reason}`)}</span></p>)}
        </div>
        {error && <p role="alert" className="whitespace-pre-wrap text-foreground-destructive">{error}</p>}
      </DialogContentArea>
      <DialogFooter>
        <Button variant="secondary" onClick={onClose} disabled={busy}>{t('agentHome.cancel')}</Button>
        <Button variant="primary" onClick={() => void apply()} disabled={busy} data-testid="agent-home-reimport-apply">{t('agentHome.apply')}</Button>
      </DialogFooter>
  </div>
}
