import { useEffect, useState, useSyncExternalStore } from 'react'
import { observer } from 'mobx-react-lite'
import { readAssistantShellBridge } from '../../lib/assistantShellBridge'
import { ASSISTANT_APP_ID } from '../../lib/assistantEntry'
import { rendererLogger } from '../../lib/log'
import { useAuth } from '../../store/auth'
import { events, rpc } from '@/session/renderer/lib/ipc'
import { LOCAL_HOST, useInstalledApps } from '@/session/renderer/features/extensions/installed-extensions'
import { extensionsInventoryChangedChannel } from '@/session/shared/extensions/marketEvents'

const log = rendererLogger('assistant/app-entry')
const noop = () => () => undefined
/** A sync main could not verify (the database did not answer): asked again after these waits, then left to the next change. */
const ENTRY_SYNC_RETRY_MS: readonly number[] = [5_000, 30_000, 120_000]

/**
 * Whenever the window's assistant changes — the account, found / none, its private chat — or the assistant App does
 * (installed, updated, switched, its grant or choice), main is asked to bring the trusted App's binding to that chat
 * (`syncAssistantAppEntry`, electron/.../assistant-app-entry.ts), so an installed assistant App's page sits beside the
 * assistant's chat. Background only: a failure is logged and tried again, never shown. The App is bound only once the
 * assistant's setup is ready for that chat (main answers `pending` before).
 */
export const AssistantAppEntryHost = observer(function AssistantAppEntryHost() {
  const { user } = useAuth()
  const ownerId = user?.id ?? null
  const shell = readAssistantShellBridge()
  const snapshot = useSyncExternalStore(shell?.subscribe ?? noop, () => shell?.getSnapshot() ?? null)
  const mine = snapshot && ownerId && snapshot.ownerId === ownerId ? snapshot : null
  // The chat the window shows as the assistant's; null while it shows none (main decides whether that means "closed").
  const chatId = mine?.assistantState === 'found' ? mine.chatId : null
  const known = !!mine && (mine.assistantState === 'found' || mine.assistantState === 'none')
  // Where the assistant's setup is (`setup`) and whether it is still being made (`preparing`): its private chat is known before
  // the assistant is ready, and the binding waits for ready (main: `pending`), so the end of the setup is asked again.
  const setupStep = mine?.setup ?? null
  const preparing = mine?.preparing === true
  // The App as installed here (version, origin, switch): a change asks main again. Not read yet = its own key (asked again once read).
  const installedApps = useInstalledApps(LOCAL_HOST)
  const apps = installedApps.state === 'value' ? installedApps.value : null
  const manifest = apps?.manifestFor(ASSISTANT_APP_ID)
  const installed = !apps ? null : manifest ? JSON.stringify([manifest.version, apps.origins[ASSISTANT_APP_ID] ?? null, apps.isEnabled(ASSISTANT_APP_ID)]) : ''
  const [changes, setChanges] = useState(0)
  useEffect(() => events.on(extensionsInventoryChangedChannel, (note) => {
    if (!note?.extensionId || note.extensionId === ASSISTANT_APP_ID) setChanges((n) => n + 1)
  }), [])

  useEffect(() => {
    if (!ownerId || !known) return
    let disposed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const ask = (attempt: number) => {
      // Started inside the promise: a window without its host bridge refuses here, never in the effect.
      void Promise.resolve().then(() => rpc.extensions.syncAssistantAppEntry({ ownerId, chatId })).then((result) => {
        if (disposed) return
        if (!result.success) throw new Error(result.error)
        if (result.data.ownerId !== ownerId) return
        if (result.data.outcome === 'unverified' && attempt < ENTRY_SYNC_RETRY_MS.length) {
          timer = setTimeout(() => ask(attempt + 1), ENTRY_SYNC_RETRY_MS[attempt])
        }
      }).catch((error: unknown) => {
        if (!disposed) log.warn({ error }, 'Could not bring the assistant App to the assistant\'s chat')
      })
    }
    ask(0)
    return () => {
      disposed = true
      if (timer) clearTimeout(timer)
    }
  }, [ownerId, known, chatId, installed, changes, setupStep, preparing])

  return null
})
