import { createElement } from 'react'
import { i18n } from '@/i18n'
import { customModels } from '@renderer/features/sessions/session-config/custom-models'
import { Import } from '@/lib/icons'
import { notify, persistentNotices, withdrawNotice } from '@/lib/notices'
import { ofMachine, replica } from '@/lib/replica'
import type { AgentHomeScan } from '@gugu/session-core/workspace-server/agent-config'
import { getAgentConfigRuntimeClient } from '@renderer/lib/agent-config/runtime-client'
import { openAgentHomeImportPage, scanMachineAgentHomes } from './ensure-agent-home'
import { machineLabel, machineLinkState, onEachMachine, subscribeMachineLink } from '@renderer/lib/machine-clients'
import { rendererLogger } from '@/lib/log'
import { events } from '@renderer/lib/ipc'
import { sessionAgentStatusChangedChannel } from '@shared/core/sessions/sessionEvents'

const key = 'gugu.firstInstallImport.v1'
const shown = new Set<string>()
const log = rendererLogger('settings/first-install-import')

/**
 * @@@first-install-offer - the card offers what Data Import would: something in a group the import takes by default (hooks
 * are not). A native directory alone is nothing to import: a harness leaves scratch files there on its first start
 * (Codex writes `~/.codex/tmp`), including the one Gugu has just installed.
 */
function offersImport(home: AgentHomeScan): boolean {
  return home.needsImport && !home.migration && !home.migrationPreparation
    && home.groups.some(({ id, count }) => id !== 'hooks' && count > 0)
}

async function scanFirstInstallHomes(): Promise<AgentHomeScan[]> {
  const client = await getAgentConfigRuntimeClient()
  const result = await client.scanAgentHomes({ firstInstallOnly: true })
  if (!result.success) throw new Error('Could not detect local configuration for import')
  return result.data
}

export const firstInstallImportHomes = replica({
  name: 'firstInstallImportHomes',
  ...ofMachine,
  read: async (_device: string, machine: string | null = null): Promise<AgentHomeScan[]> =>
    (await (machine ? scanMachineAgentHomes(machine, true) : scanFirstInstallHomes())).filter(offersImport),
})

function noticeKeyFor(machine: string | null, accountId?: string): string {
  return accountId ? `${key}:${encodeURIComponent(accountId)}:${encodeURIComponent(machine ?? 'local')}` : machine ? `${key}:${encodeURIComponent(machine)}` : key
}

/** Closed under an older build: that build wrote these flags. Nothing writes them now; a card closed now stays in the bell. */
function closedByOlderBuild(noticeKey: string, machine: string | null): boolean {
  try { return !!(localStorage.getItem(noticeKey) || (!machine && localStorage.getItem(key))) } catch { return false }
}

export function showFirstInstallImportNotice(homes: readonly AgentHomeScan[], machine: string | null = null, accountId?: string, modelCount = 0): void {
  if (homes.length || modelCount) raiseNotice(machine, accountId)
}

function raiseNotice(machine: string | null, accountId?: string): void {
  const noticeKey = noticeKeyFor(machine, accountId)
  if (shown.has(noticeKey) || closedByOlderBuild(noticeKey, machine)) return
  shown.add(noticeKey)
  const t = i18n.getFixedT(null, 'main')
  // The card stays up: its words are read when it is drawn (NoticeText), so a language switch redraws them.
  notify({
    key: noticeKey, title: () => t('firstInstallImport.title'), description: () => machine ? t('firstInstallImport.remoteDescription', { machine: machineLabel(machine) }) : t('firstInstallImport.description'),
    ongoing: true, icon: createElement(Import, { size: 16 }),
    action: { label: () => t('settings.dataImport.action'), onClick: () => {
      openAgentHomeImportPage(machine)
      persistentNotices.close(noticeKey)
    } },
  })
}

const pendingKey = (accountId: string) => `gugu.firstResultPending.v1:${encodeURIComponent(accountId)}`

/** A new account: its import card waits for the first finished turn, so nothing sits over the first screen. */
export function holdFirstInstallImportNotices(accountId: string): void {
  try { localStorage.setItem(pendingKey(accountId), '1') } catch { /* The card then shows right away. */ }
}

export function watchFirstInstallImportNotices(accountId: string): () => void {
  let pending = false
  try { pending = localStorage.getItem(pendingKey(accountId)) !== null } catch { /* Nothing was held. */ }
  if (!pending) return watchNow(accountId)
  let stop: (() => void) | undefined
  const off = events.on(sessionAgentStatusChangedChannel, ({ reading }) => {
    if (stop || reading?.status !== 'idle' || reading.detail !== 'done') return
    off()
    try { localStorage.removeItem(pendingKey(accountId)) } catch { /* It waits for one more result next time. */ }
    stop = watchNow(accountId)
  })
  return () => { off(); stop?.() }
}

/**
 * Reuse the same notice on connected machines; no new notice entry point or automatic import. The watch lives as long as
 * the signed-in account: stopping it (sign-out, another account) withdraws the notices it raised for that account, which
 * come back on its next sign-in unless the person handled or closed them.
 */
function watchNow(accountId: string): () => void {
  let active = true
  const raised = new Set<string>()
  // @@@ask-once - answering walks a machine's configuration homes on its main thread, so it is asked once per sign-in,
  // ❌ again each time its link reopens; a machine whose card the person already closed is not asked at all.
  const asked = new Set<string>()
  const read = (machine: string | null) => {
    const noticeKey = noticeKeyFor(machine, accountId)
    if (asked.has(noticeKey) || closedByOlderBuild(noticeKey, machine)) return
    asked.add(noticeKey)
    // A closed card stays off the deck; raising it is what keeps its row in the bell pressable.
    if (persistentNotices.closed(noticeKey)) {
      raiseNotice(machine, accountId)
      raised.add(noticeKey)
      return
    }
    void Promise.allSettled([firstInstallImportHomes.fetch(machine), machine ? Promise.resolve([]) : customModels.fetch(null)]).then(([homes, models]) => {
      if (!active) return
      // A read that failed is asked again when the link next opens.
      if (homes.status === 'rejected' || models.status === 'rejected') asked.delete(noticeKey)
      if (homes.status === 'rejected') log.error({ error: String(homes.reason), machine }, 'read configuration import suggestions failed')
      if (models.status === 'rejected') log.error({ error: String(models.reason), machine }, 'read model import suggestions failed')
      showFirstInstallImportNotice(homes.status === 'fulfilled' ? homes.value : [], machine, accountId, models.status === 'fulfilled' ? models.value.filter(model => model.pendingImport).length : 0)
      raised.add(noticeKey)
    }).catch((error: unknown) => log.error({ error: String(error), machine }, 'read configuration import suggestions failed'))
  }
  read(null)
  const stop = onEachMachine(machine => {
    const check = () => { if (machineLinkState(machine) === 'open') read(machine) }
    check()
    return subscribeMachineLink(machine, check)
  })
  return () => {
    active = false
    stop()
    for (const noticeKey of raised) {
      if (!shown.delete(noticeKey)) continue
      withdrawNotice(noticeKey)
    }
  }
}
