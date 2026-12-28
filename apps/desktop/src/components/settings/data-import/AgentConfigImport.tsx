import { useId, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { Sheet } from '@/components/ui/Sheet'
import { useReplica } from '@/lib/replica'
import { useTheme } from '@/store/theme'
import { SessionUiTheme } from '@/components/sessionpage/SessionUiTheme'
import { getAgentConfigRuntimeClient } from '@renderer/lib/agent-config/runtime-client'
import { agentHome, readAgentHomeDiff } from '@renderer/features/settings/subscriptions/ensure-agent-home'
import { ReimportDialog } from '@renderer/features/settings/subscriptions/ReimportDialog'
import { AgentHomeSkippedFiles } from './AgentHomeSkippedFiles'
import { SettingsGroup, SettingsRow } from '../SettingsPrimitives'
import type { AgentHomeDiff, AgentHomeScan } from '@gugu/session-core/workspace-server/agent-config'
import { importSourceCounts } from './import-replicas'
import { pickGroups, pickedGroups } from './terminal-configuration-provider'

/**
 * The Terminal configuration category inside a CLI's app row. Before the first import: the groups to take in (the app's
 * Import or Import all takes them). After it: files the import left out.
 */
export function TerminalConfigurationDetail({ cli, providerId, machine }: { cli: string; providerId: string; machine: string | null }) {
  const { t } = useTranslation('main')
  const reading = useReplica(agentHome, [machine, cli])
  const [, picked] = useState(0)
  if (reading.state !== 'value' || !reading.value?.sourceReadable) return null
  const home = reading.value
  if (!home.needsImport) return <><AgentHomeSkippedFiles issues={home.issues} />{home.upgradeIssues && <AgentHomeSkippedFiles issues={home.upgradeIssues} />}</>
  const groups = home.groups.filter(({ count }) => count > 0)
  const ticked = pickedGroups(machine, cli, groups.map(({ id }) => id))
  return <fieldset className="mt-1 flex flex-wrap gap-x-4 gap-y-1" aria-label={t('agentHome.local')}>
    {groups.map(({ id }) => <label className="flex items-center gap-2" key={id}>
      <input type="checkbox" value={id} checked={ticked.includes(id)} onChange={(event) => {
        pickGroups(machine, cli, event.target.checked ? [...ticked, id] : ticked.filter((group) => group !== id))
        picked((count) => count + 1)
        void importSourceCounts.refresh(providerId, machine)
      }} />
      {t(`agentHome.groups.${id}`)}
    </label>)}
  </fieldset>
}

/** After a CLI's first import: the review of every difference between the terminal and Gugu, decided one by one. */
export function TerminalConfigurationReview({ cli, providerId, machine }: { cli: string; providerId: string; machine: string | null }) {
  const { t } = useTranslation('main')
  const titleId = useId()
  const { theme } = useTheme()
  const reading = useReplica(agentHome, [machine, cli])
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [diff, setDiff] = useState<AgentHomeDiff | null>(null)
  if (reading.state !== 'value' || !reading.value?.sourceReadable || reading.value.needsImport) return null
  async function open() {
    setBusy(true)
    setFailed(false)
    try { setDiff(await readAgentHomeDiff(cli, machine)) }
    catch { setFailed(true) }
    finally { setBusy(false) }
  }
  function finish() {
    setDiff(null)
    void agentHome.refresh(machine, cli).catch(() => setFailed(true))
    void importSourceCounts.refresh(providerId, machine)
  }
  return <>
    {failed && <span role="alert" className="gg-import-meta text-[var(--danger-fg)]">{t('agentHome.configurationImportFailed')}</span>}
    <Button variant="secondary" size="sm" disabled={busy} onClick={() => void open()}>{t('agentHome.reimport')}</Button>
    {diff && <Sheet onClose={() => setDiff(null)} titleId={titleId} desktopWidth="min(512px, 100%)"
      desktopMaxHeight="calc(100dvh - 32px)" dimNested zIndex="var(--z-settings-modal)">
      <SessionUiTheme theme={theme} skin>
        <ReimportDialog providerId={cli} machine={machine} diff={diff} titleId={titleId}
          onClose={() => setDiff(null)} onSuccess={finish} />
      </SessionUiTheme>
    </Sheet>}
  </>
}
