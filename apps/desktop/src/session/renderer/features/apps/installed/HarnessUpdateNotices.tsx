import { useEffect } from 'react'
import type { AgentProviderId } from '@gugu/session-plugins/agents'
import { dismissNotice, notify, withdrawNotice, type NoticeSpec } from '@/lib/notices'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { useInstalledAgentRows } from '@renderer/features/apps/panel/installed-agent-rows'
import { agentOperationNoticeKey, useAgentOperationFailures } from '@renderer/lib/stores/use-agent-installation-statuses'
import { installedAgentControl } from './installed-agent-control'

/** The update notices on screen, by agent: what each one says now (its signature). */
const posted = new Map<string, string>()
/** Agents already told as having no update to offer, so that is said once and leaves their later toasts alone. */
const over = new Set<string>()

/**
 * A notice in the bell when the agent program Gugu installed (the copy in use) has a newer version, with 「更新」 running
 * the same update the installed list and the agent's page run. Gugu turns the harnesses' own updaters off (`selfUpdate`),
 * so without it a managed copy stays on the version it was installed at while the vendor's catalog moves on.
 *
 * One notice per agent, under the agent's operation key. It follows that agent's install / update wherever it was started
 * (the busy set and the failures are the mutation cache's, shared by every entry point): updating — waiting, no button, so
 * a second press cannot start a second run; failed — the failure in its place (the operation's failure toast, sent under
 * the same key, is replaced by it), with 「更新」 to try again. No longer offered (succeeded, or the copy not the one in
 * use): the notice is taken back (the operation's own toast says it is done). The matter is over only once the statuses
 * are read and Gugu's copy is the latest: then a closed card is forgotten and the next release shows. Statuses not read
 * (an account switch, the app just opened) say nothing, and a closed card stays closed. A newer version while it sits in
 * the bell brings it back (new words). A copy the person installed themselves gets no notice.
 */
export function HarnessUpdateNotices() {
  const { rows, operations, busy } = useInstalledAgentRows('')
  const failures = useAgentOperationFailures()
  const wanted = new Map<string, { signature: string; notice: NoticeSpec }>()
  // Until the statuses are read, a row carries the agent's own payload, which says nothing about an update.
  const read = operations.reading.state === 'value'
  const upToDate: string[] = []
  for (const { agent, reading } of rows) {
    const id = agent.id as AgentProviderId
    const updating = busy.has(id)
    const control = installedAgentControl(agent, reading, updating)
    if (read && control.managedUpToDate) upToDate.push(id)
    const step = control.update
    if (!step || control.managedUpdateVersion === null) continue
    const name = agent.name
    const version = control.managedUpdateVersion
    const failure = updating ? null : failures.get(id) ?? null
    const action = {
      label: () => translateSessionMessage('agentsPage.updateAction'),
      onClick: () => {
        const run = step.kind === 'update' ? operations.updateAsync : operations.installAsync
        // The operation reports its own outcome (this notice, its toasts); nothing to add here.
        void run({ id, method: step.method, registry: step.registry }).catch(() => undefined)
      },
    }
    const bell = (what: string) => ({ name, what })
    const notice: NoticeSpec = updating
      ? { ongoing: true, tier: 'info', waiting: true, title: () => translateSessionMessage('agentsPage.updatingNotice', { name, version }),
        bell: bell(translateSessionMessage('agentsPage.updatingBell', { version })) }
      : failure
        ? { ongoing: true, tier: 'error', title: () => translateSessionMessage('agentsPage.updateFailedTitle', { name }), description: failure.message, action,
          bell: bell(translateSessionMessage('agentsPage.updateFailedBell', { version })) }
        : { ongoing: true, tier: 'info', title: () => translateSessionMessage('agentsPage.updateNotice', { name, version }), action,
          bell: bell(translateSessionMessage('agentsPage.updateBell', { version })) }
    const state = updating ? 'updating' : failure ? `failed:${failure.message}` : 'offered'
    wanted.set(id, { signature: `${version}\n${state}`, notice })
  }
  const signature = [...wanted].map(([id, entry]) => `${id}\n${entry.signature}`).sort().join('\n\n')

  const settled = upToDate.sort().join('\n')

  useEffect(() => {
    for (const id of over) if (!upToDate.includes(id)) over.delete(id)
    for (const id of upToDate) {
      if (over.has(id)) continue
      over.add(id)
      dismissNotice(agentOperationNoticeKey(id))
      posted.delete(id)
    }
    for (const id of posted.keys()) {
      if (wanted.has(id)) continue
      withdrawNotice(agentOperationNoticeKey(id))
      posted.delete(id)
    }
    for (const [id, entry] of wanted) {
      if (posted.get(id) === entry.signature) continue
      posted.set(id, entry.signature)
      notify({ ...entry.notice, key: agentOperationNoticeKey(id) })
    }
    // `wanted` is rebuilt every render; what each notice says (the signature) is what this effect follows.
  }, [signature, settled])

  // Gone with this component (the session page closing): nothing would take them back, so they are withdrawn.
  useEffect(() => () => {
    for (const id of posted.keys()) withdrawNotice(agentOperationNoticeKey(id))
    posted.clear()
    over.clear()
  }, [])

  return null
}
