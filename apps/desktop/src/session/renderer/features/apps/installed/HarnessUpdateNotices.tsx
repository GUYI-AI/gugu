import { useEffect } from 'react'
import type { AgentProviderId } from '@gugu/session-plugins/agents'
import { dismissNotice, notify } from '@/lib/notices'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { useInstalledAgentRows } from '@renderer/features/apps/panel/installed-agent-rows'
import { installedAgentControl } from './installed-agent-control'

/** The update notices on screen, by agent: the key each is up under. */
const posted = new Map<string, string>()

export const harnessUpdateNoticeKey = (id: string, versions: readonly string[]) => `harness-update:${id}@${versions.join('+')}`

/**
 * A notice in the bell when the agent program Gugu installed (the copy in use) has a newer version, with 「更新」 running
 * the same update the installed list and the agent's page run. Gugu turns the harnesses' own updaters off (`selfUpdate`),
 * so without it a managed copy stays on the version it was installed at while the vendor's catalog moves on.
 *
 * One notice per agent and version (the key carries the versions); it is taken back once that update is no longer offered
 * (updated, or the copy is no longer the one in use). A copy the person installed themselves gets no notice.
 */
export function HarnessUpdateNotices() {
  const { rows, operations, busy } = useInstalledAgentRows('')
  const wanted = new Map<string, { key: string; name: string; versions: string[]; run: () => Promise<void> }>()
  for (const { agent, reading } of rows) {
    const id = agent.id as AgentProviderId
    const control = installedAgentControl(agent, reading, busy.has(id))
    const step = control.update
    if (!step || !control.managedUpdateVersions) continue
    wanted.set(id, {
      key: harnessUpdateNoticeKey(id, control.managedUpdateVersions),
      name: agent.name,
      versions: control.managedUpdateVersions,
      run: async () => {
        const run = step.kind === 'update' ? operations.updateAsync : operations.installAsync
        await run({ id, method: step.method, registry: step.registry })
      },
    })
  }
  const signature = [...wanted.values()].map((entry) => entry.key).sort().join('\n')

  useEffect(() => {
    for (const [id, key] of posted) {
      if (wanted.get(id)?.key === key) continue
      dismissNotice(key)
      posted.delete(id)
    }
    for (const [id, entry] of wanted) {
      if (posted.get(id) === entry.key) continue
      posted.set(id, entry.key)
      const version = entry.versions.filter(Boolean).join(' / ')
      notify({
        key: entry.key,
        ongoing: true,
        tier: 'info',
        title: () => translateSessionMessage('agentsPage.updateNotice', { name: entry.name, version }),
        // The mutation reports its own outcome (toasts); the reading it refreshes takes this notice back.
        action: { label: () => translateSessionMessage('agentsPage.updateAction'), onClick: () => void entry.run() },
      })
    }
    // `wanted` is rebuilt every render; its keys (the signature) are what this effect follows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature])

  // Gone with this component (the session page closing): nothing would take them back, so they go too.
  useEffect(() => () => {
    for (const key of posted.values()) dismissNotice(key)
    posted.clear()
  }, [])

  return null
}
