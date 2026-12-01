import { useEffect, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { AssistantSettingsPage, AssistantSetupPage } from '../assistant/AssistantSettingsPage'
import { ConnectorsSection } from '../settings/ConnectorsSection'
import { appHostLayerSlotKey, installAppHostLayerBridge, readAppHostLayerBridge, retainAppHostLayers, setAppHostLayerAccount, type AppHostLayers } from '../../lib/appHostLayerBridge'
import { installShellSlots, readShellSlots } from '../../lib/shellSlots'
import { useAuth } from '../../store/auth'
import { events } from '@/session/renderer/lib/ipc'
import { LOCAL_HOST, useInstalledApps } from '@/session/renderer/features/extensions/installed-extensions'
import { extensionsInventoryChangedChannel } from '@/session/shared/extensions/marketEvents'
import { reportHostLayers } from './appHostLayer'

installShellSlots()
installAppHostLayerBridge()

const EMPTY: ReadonlyMap<string, HTMLElement> = new Map()
const NONE: AppHostLayers = Object.freeze({})
const noop = () => () => undefined

/**
 * #1925 (API 46) The host pages over Apps' panels, one per App (app-host-layer.ts): the shell's half. Each is the built-in
 * page itself — the assistant's setup guide (AssistantSetupPage), its settings (AssistantSettingsPage), the apps connected
 * to it (ConnectorsSection) — drawn in the cell the App's panel leaves for it, for the account it was opened for and no other.
 *
 * Taken away at once when that changes: another account; the App switched off or removed, or main naming its grant or choice
 * as changed (the session page closes a panel page whose App page went, or whose assistant this window no longer shows).
 * Each open and close is told to main (`reportHostLayer`), which tells the App only that a host page is there. Nothing of a
 * page reaches the App.
 */
export function AppHostLayerHost() {
  const { user } = useAuth()
  const ownerId = user?.id ?? null
  // What is installed here and on: not read yet = null, and no page is taken away for it (❌ every App counted as off).
  const installed = useInstalledApps(LOCAL_HOST)
  const apps = installed.state === 'value' ? installed.value : null
  const onKey = apps ? apps.manifests.filter((manifest) => apps.isEnabled(manifest.id)).map((manifest) => manifest.id).join('\n') : null
  const bridge = readAppHostLayerBridge()
  const layers = useSyncExternalStore(bridge?.subscribe ?? noop, () => bridge?.getSnapshot() ?? NONE)

  // Only this account's pages open (before anything below is drawn for it).
  setAppHostLayerAccount(ownerId)
  // Main named this App's grant, choice, switch or installation as changed (no App named: all of them): its page goes.
  useEffect(() => events.on(extensionsInventoryChangedChannel, (note) => {
    const changed = note?.extensionId
    retainAppHostLayers((extensionId) => changed !== undefined && extensionId !== changed)
  }), [])
  useEffect(() => {
    if (onKey === null) return
    const on = new Set(onKey ? onKey.split('\n') : [])
    // A page of the assistant's panel: while the App is installed and on (its page gone, or the assistant: the session page closes it).
    retainAppHostLayers((extensionId, layer) => layer.ownerId === ownerId && on.has(extensionId))
  }, [ownerId, onKey, layers])
  useEffect(() => reportHostLayers(layers), [layers])

  return <AppHostLayerPortals ownerId={ownerId} layers={layers} />
}

/** Each App's host page, drawn into the cell its panel leaves — for the account it was opened for. */
function AppHostLayerPortals({ ownerId, layers }: { ownerId: string | null; layers: AppHostLayers }) {
  const slots = readShellSlots()
  const entries = useSyncExternalStore(slots?.subscribeSlots ?? noop, () => slots?.getSlots() ?? EMPTY)
  return (
    <>
      {Object.entries(layers).flatMap(([extensionId, layer]) => {
        const element = entries.get(appHostLayerSlotKey(extensionId))
        if (!element || !ownerId || layer.ownerId !== ownerId) return []
        // The assistant's own pages this tree draws. The panel's other pages need nothing of this tree: the session page draws
        // them (app-host-layer.tsx).
        const page = layer.kind === 'assistant-setup' ? <AssistantSetupPage />
          : layer.kind === 'assistant-settings' ? <AssistantSettingsPage panelNavigation />
          : layer.kind === 'assistant-connected-apps' ? <ConnectorsSection panelNavigation />
          : null
        return page ? [createPortal(page, element, `${extensionId}#${layer.kind}`)] : []
      })}
    </>
  )
}
