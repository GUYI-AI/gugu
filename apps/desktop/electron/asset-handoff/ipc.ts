import { dialog, type BrowserWindow, type IpcMain } from 'electron'
import { edition } from '@gugu/edition/main'
import type { Contribution, ContributionResult, HandoffResult } from '../../shared/asset-handoff'
import { hostText } from '../../shared/host-localization'
import { isNativeAccountSender } from '../account-closure/ipc'
import { hostCopy } from '../host-locale-store'
import { personalSources, type DeviceFor, type ReadAuth } from './authority'
import { listGroupFiles, uploadGroupFile, type UploadHeld } from './files'
import { createInventory, handoffRequest } from './inventory'

type AccountHost = { deviceId: DeviceFor; handoff(request: Contribution): Promise<ContributionResult> }
type Inventory = ReturnType<typeof createInventory>
const plain = (value: string) => value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ')

async function confirm(win: BrowserWindow, selected: ReturnType<Inventory['consume']>) {
  const copy = hostCopy().assetHandoff
  const rows = selected.map(item => item.action === 'return'
    ? hostText(copy.records, { name: plain(item.agent.name || item.agent.id) })
    : hostText(copy.file, { name: plain(item.file.filename) }))
  const { response } = await dialog.showMessageBox(win, {
    type: 'question', buttons: [copy.cancel, copy.confirm], defaultId: 0, cancelId: 0,
    message: copy.title, detail: [copy.detail, '', ...rows].join('\n'),
  })
  return response === 1
}

/** Only the signed-in desktop's top frame. No remote automation route. The first read is a
 * names-only manifest. Reading contents requires a second decision on the original device. */
export function registerAssetHandoff(ipc: Pick<IpcMain, 'handle'>, window: () => BrowserWindow | null,
  readAuth: ReadAuth, account: AccountHost, upload: UploadHeld) {
  if (!edition.managedHost) return
  let pending: { win: BrowserWindow; inventory: Inventory } | undefined
  let submitting = false
  let generation = 0
  ipc.handle('assets:handoff', async (event, input: unknown) => {
    try {
      const win = window()
      const active = () => win === window() && isNativeAccountSender(event, win)
      if (!win || !active() || submitting) throw new Error('Unavailable')
      const command = handoffRequest.parse(input)
      const requestId = ++generation
      const previous = pending
      pending = undefined
      if (command.action === 'list') {
        const current = await personalSources(readAuth, account.deviceId)
        const files = await listGroupFiles(current.accessToken, current.owner.deviceId)
        await current.accessToken()
        if (!active() || generation !== requestId) throw new Error('Stale')
        const inventory = createInventory(current, files)
        pending = { win, inventory }
        return inventory.sources
      }
      if (previous?.win !== win) throw new Error('Stale')
      const { inventory } = previous
      const selected = inventory.consume(command.choices)
      submitting = true
      try {
        const accepted = await confirm(win, selected)
        const results: HandoffResult[] = []
        for (const [index, entry] of selected.entries()) {
          const { id, action, revision } = command.choices[index]
          let outcome: ContributionResult | 'cancelled' = 'cancelled'
          if (accepted) {
            try {
              if (!active()) throw new Error('Window changed')
              const current = await personalSources(readAuth, account.deviceId)
              if (!active() || !inventory.current(current, entry)) outcome = 'stale'
              else if (entry.action === 'upload') {
                outcome = await uploadGroupFile(entry.file, current.owner, current.accessToken, upload)
              } else {
                outcome = await account.handoff({ ...current.owner, operationId: revision,
                  agentId: entry.agent.id, agentRevision: entry.agent.revision, action: entry.action })
              }
            } catch { outcome = 'failed' }
          }
          results.push(outcome === 'done' ? { id, action, state: 'done' } : { id, action, state: 'failed', error: outcome })
        }
        return results
      } finally { submitting = false }
    } catch {
      // Safe even when a parser or a downstream service echoes part of the input.
      throw new Error('Handoff unavailable')
    }
  })
}
