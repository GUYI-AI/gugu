import { useId, useState, type FormEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { Sheet } from '@/components/ui/Sheet'
import { useReplica } from '@/lib/replica'
import { getAgentConfigRuntimeClient } from '@renderer/lib/agent-config/runtime-client'
import { agentHome, readAgentHomeDiff } from '@renderer/features/settings/subscriptions/ensure-agent-home'
import { ReimportDialog } from '@renderer/features/settings/subscriptions/ReimportDialog'
import { AgentHomeSkippedFiles } from './AgentHomeSkippedFiles'
import { SettingsGroup, SettingsRow } from '../SettingsPrimitives'
import type { AgentHomeDiff, AgentHomeScan } from '@gugu/session-core/workspace-server/agent-config'
import { importSourceCounts } from './import-replicas'
import { pickGroups, pickedGroups } from './terminal-configuration-provider'

/** One terminal's row; `grouped` leaves the Terminal configuration heading to the caller, which lists every terminal under one. */
export function AgentConfigImport({ providerId, machine = null, grouped = false }: { providerId: string; machine?: string | null; grouped?: boolean }) {
  // A changed target owns a fresh form: selections, errors and an open diff never cross machines.
  return <AgentConfigImportForm key={`${machine ?? 'local'}:${providerId}`} providerId={providerId} machine={machine} grouped={grouped} />
}

function AgentConfigImportForm({ providerId, machine, grouped }: { providerId: string; machine: string | null; grouped: boolean }) {
  const { t } = useTranslation('main')
  const titleId = useId()
  const reading = useReplica(agentHome, [machine, providerId])
  const preparing = reading.state === 'value' && Boolean(reading.value?.migrationPreparation)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [picked, setPicked] = useState<Set<string>>()
  const [issues, setIssues] = useState<AgentHomeScan['issues']>([])
  const [diff, setDiff] = useState<AgentHomeDiff | null>(null)
  if (reading.state === 'error') return <p role="status" className="gg-import-meta">{t('agentHome.migrationReadFailed')}</p>
  if (reading.state !== 'value' || !reading.value?.sourceReadable || preparing) return null
  const home = reading.value
  const groups = home.groups.filter(({ count }) => count > 0)
  if (home.needsImport && groups.length === 0) return null
  const groupIds = groups.filter(({ id }) => picked ? picked.has(id) : id !== 'hooks').map(({ id }) => id)

  async function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (home.needsImport && groupIds.length === 0) return
    setBusy(true)
    setFailed(false)
    try {
      if (!home.needsImport) {
        setDiff(await readAgentHomeDiff(home.providerId, machine))
        return
      }
      const client = await getAgentConfigRuntimeClient(machine)
      const result = await client.importAgentHome({ providerId: home.providerId, groups: groupIds })
      if (!result.success) throw new Error('Could not import terminal configuration')
      setIssues(result.data.issues)
      await agentHome.refresh(machine, providerId)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  function finishReimport() {
    setDiff(null)
    void agentHome.refresh(machine, providerId).catch(() => setFailed(true))
  }

  const row = <>
    <form data-testid={`${providerId}-config-import`} onSubmit={(event) => void apply(event)}>
      <SettingsRow title={home.name}
        description={<>
          {home.needsImport && <fieldset className="mt-1 flex flex-wrap gap-x-4 gap-y-1" disabled={busy} aria-label={t('agentHome.local')}>
            {groups.map(({ id }) => <label className="flex items-center gap-2" key={id}>
              <input type="checkbox" value={id} checked={groupIds.includes(id)} onChange={(event) => {
                const next = new Set<string>(groupIds)
                if (event.target.checked) next.add(id)
                else next.delete(id)
                setPicked(next)
              }} />
              {t(`agentHome.groups.${id}`)}
            </label>)}
          </fieldset>}
          {failed && <span role="alert" className="text-[var(--danger-fg)]">{t('agentHome.configurationImportFailed')}</span>}
          <AgentHomeSkippedFiles issues={issues} />
        </>}
        control={<Button type="submit" variant="secondary" size="sm" disabled={busy || (home.needsImport && groupIds.length === 0)}>
          {t(home.needsImport ? 'settings.dataImport.action' : 'agentHome.reimport')}
        </Button>} />
    </form>
    {diff && <Sheet onClose={() => setDiff(null)} titleId={titleId} desktopWidth="min(672px, 100%)"
      desktopMaxHeight="calc(100dvh - 32px)" dimNested zIndex="var(--z-settings-modal)">
      <ReimportDialog providerId={home.providerId} machine={machine} diff={diff} titleId={titleId}
        onClose={() => setDiff(null)} onSuccess={finishReimport} />
    </Sheet>}
  </>
  return grouped ? row : <SettingsGroup title={t('agentHome.local')}>{row}</SettingsGroup>
}

/** The Terminal configuration heading over every terminal's row; it is not shown while no terminal has a row. */
export function TerminalConfigurationGroup({ children }: { children: ReactNode }) {
  const { t } = useTranslation('main')
  return <SettingsGroup title={t('agentHome.local')} className="not-has-[.gg-settings-card>*]:hidden">{children}</SettingsGroup>
}

/**
 * The Terminal configuration category inside a CLI's app row. Before the first import: the groups to take in (the app's
 * Import or Import all takes them). After it: files the import left out.
 */
export function TerminalConfigurationDetail({ cli, providerId }: { cli: string; providerId: string }) {
  const { t } = useTranslation('main')
  const reading = useReplica(agentHome, [null, cli])
  const [, picked] = useState(0)
  if (reading.state !== 'value' || !reading.value?.sourceReadable) return null
  const home = reading.value
  if (!home.needsImport) return <AgentHomeSkippedFiles issues={home.issues} />
  const groups = home.groups.filter(({ count }) => count > 0)
  const ticked = pickedGroups(cli, groups.map(({ id }) => id))
  return <fieldset className="mt-1 flex flex-wrap gap-x-4 gap-y-1" aria-label={t('agentHome.local')}>
    {groups.map(({ id }) => <label className="flex items-center gap-2" key={id}>
      <input type="checkbox" value={id} checked={ticked.includes(id)} onChange={(event) => {
        pickGroups(cli, event.target.checked ? [...ticked, id] : ticked.filter((group) => group !== id))
        picked((count) => count + 1)
        void importSourceCounts.refresh(providerId, null)
      }} />
      {t(`agentHome.groups.${id}`)}
    </label>)}
  </fieldset>
}

/** After a CLI's first import: the review of every difference between the terminal and Gugu, decided one by one. */
export function TerminalConfigurationReview({ cli, providerId }: { cli: string; providerId: string }) {
  const { t } = useTranslation('main')
  const titleId = useId()
  const reading = useReplica(agentHome, [null, cli])
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [diff, setDiff] = useState<AgentHomeDiff | null>(null)
  if (reading.state !== 'value' || !reading.value?.sourceReadable || reading.value.needsImport) return null
  async function open() {
    setBusy(true)
    setFailed(false)
    try { setDiff(await readAgentHomeDiff(cli, null)) }
    catch { setFailed(true) }
    finally { setBusy(false) }
  }
  function finish() {
    setDiff(null)
    void agentHome.refresh(null, cli).catch(() => setFailed(true))
    void importSourceCounts.refresh(providerId, null)
  }
  return <>
    {failed && <span role="alert" className="gg-import-meta text-[var(--danger-fg)]">{t('agentHome.configurationImportFailed')}</span>}
    <Button variant="secondary" size="sm" disabled={busy} onClick={() => void open()}>{t('agentHome.reimport')}</Button>
    {diff && <Sheet onClose={() => setDiff(null)} titleId={titleId} desktopWidth="min(672px, 100%)"
      desktopMaxHeight="calc(100dvh - 32px)" dimNested zIndex="var(--z-settings-modal)">
      <ReimportDialog providerId={cli} machine={null} diff={diff} titleId={titleId}
        onClose={() => setDiff(null)} onSuccess={finish} />
    </Sheet>}
  </>
}
