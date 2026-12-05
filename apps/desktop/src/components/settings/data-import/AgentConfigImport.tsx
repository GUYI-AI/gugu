import { useId, useState, type FormEvent } from 'react'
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

export function AgentConfigImport({ providerId, machine = null }: { providerId: string; machine?: string | null }) {
  // A changed target owns a fresh form: selections, errors and an open diff never cross machines.
  return <AgentConfigImportForm key={`${machine ?? 'local'}:${providerId}`} providerId={providerId} machine={machine} />
}

/** How this harness's sign-in relates to the person's own: shared with their installation, or stored where Gugu cannot reference it. */
function SignInNote({ home }: { home: AgentHomeScan }) {
  const { t } = useTranslation('main')
  if (home.sharedSignIn) return <span className="gg-import-meta">{t('agentHome.sharedSignIn', { name: home.name })}</span>
  if (home.signInInFile) return <span className="gg-import-meta">{t('agentHome.signInInFile', { name: home.name })}</span>
  if (home.signInSharesMcpAuthorization) return <span className="gg-import-meta">{t('agentHome.signInSharesMcpAuthorization', { name: home.name })}</span>
  if (home.signOutKeepsPersonSignedIn) return <span className="gg-import-meta">{t('agentHome.signOutKeepsPersonSignedIn', { name: home.name })}</span>
  return null
}

function AgentConfigImportForm({ providerId, machine }: { providerId: string; machine: string | null }) {
  const { t } = useTranslation('main')
  const titleId = useId()
  const reading = useReplica(agentHome, [machine, providerId])
  const preparing = reading.state === 'value' && Boolean(reading.value?.migrationPreparation)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [picked, setPicked] = useState<Set<string>>()
  const [signIn, setSignIn] = useState(true)
  const [issues, setIssues] = useState<AgentHomeScan['issues']>([])
  const [diff, setDiff] = useState<AgentHomeDiff | null>(null)
  if (reading.state === 'error') return <p role="status" className="gg-import-meta">{t('agentHome.migrationReadFailed')}</p>
  if (reading.state !== 'value' || !reading.value?.sourceReadable || preparing) return null
  const home = reading.value
  const groups = home.groups.filter(({ count }) => count > 0)
  if (home.needsImport && groups.length === 0 && home.signInReference === undefined) return null
  const groupIds = groups.filter(({ id }) => picked ? picked.has(id) : id !== 'hooks').map(({ id }) => id)
  // Offered only where the sign-in can be referenced in the person's own root; it is never copied.
  const offersSignIn = home.signInReference !== undefined
  const bringsSignIn = offersSignIn && signIn

  async function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (home.needsImport && groupIds.length === 0 && !bringsSignIn) return
    setBusy(true)
    setFailed(false)
    try {
      if (!home.needsImport) {
        setDiff(await readAgentHomeDiff(home.providerId, machine))
        return
      }
      const client = await getAgentConfigRuntimeClient(machine)
      const result = await client.importAgentHome({ providerId: home.providerId, groups: groupIds, ...(offersSignIn ? { signIn: bringsSignIn } : {}) })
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

  return <SettingsGroup title={t('agentHome.local')} data-testid={`${providerId}-config-import`}>
    <form onSubmit={(event) => void apply(event)}>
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
            {offersSignIn && <label className="flex items-center gap-2">
              <input type="checkbox" value="sign-in" checked={signIn} onChange={(event) => setSignIn(event.target.checked)} />
              {t('agentHome.signIn')}
            </label>}
          </fieldset>}
          <SignInNote home={home} />
          {failed && <span role="alert" className="text-[var(--danger-fg)]">{t('agentHome.configurationImportFailed')}</span>}
          <AgentHomeSkippedFiles issues={issues} />
        </>}
        control={<Button type="submit" variant="secondary" size="sm" disabled={busy || (home.needsImport && groupIds.length === 0 && !bringsSignIn)}>
          {t(home.needsImport ? 'settings.dataImport.action' : 'agentHome.reimport')}
        </Button>} />
    </form>
    {diff && <Sheet onClose={() => setDiff(null)} titleId={titleId} desktopWidth="min(672px, 100%)"
      desktopMaxHeight="calc(100dvh - 32px)" dimNested zIndex="var(--z-settings-modal)">
      <ReimportDialog providerId={home.providerId} machine={machine} diff={diff} titleId={titleId}
        onClose={() => setDiff(null)} onSuccess={finishReimport} />
    </Sheet>}
  </SettingsGroup>
}
