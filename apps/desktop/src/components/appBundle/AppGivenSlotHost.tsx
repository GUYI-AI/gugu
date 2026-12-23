import { useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { UiPortalContainerProvider } from '@gugu/session-ui/react/primitives'
import { auxLayerOf } from '@renderer/app/aux-layers'
import { appsApiOf } from '@renderer/features/apps/apps-api'
import { AppGivenSection } from '@renderer/features/apps/panel/app-given-section'
import { appGivenSlotOf, installShellSlots, readShellSlots } from '../../lib/shellSlots'
import { useTheme } from '../../store/theme'
import { SessionUiTheme } from '../sessionpage/SessionUiTheme'

installShellSlots()

const EMPTY: ReadonlyMap<string, HTMLElement> = new Map()

/**
 * An App's 「谁可以使用」 (D-30), drawn into the slot its page leaves (`app-given:`, lib/session/shellSlots.ts). Its places are
 * the chat list's rows, rosters and identities (placesOfChats), which only this tree has: the App's page on the desktop is in the
 * session page's own React root, and there the section waited on an empty chat store for ever.
 */
export function AppGivenSlotHost() {
  const { theme } = useTheme()
  const slots = readShellSlots()
  const entries = useSyncExternalStore(
    (listener) => slots?.subscribeSlots(listener) ?? (() => undefined),
    () => slots?.getSlots() ?? EMPTY,
  )
  return [...entries].map(([key, element]) => {
    const slot = appGivenSlotOf(key)
    if (!slot) return null
    // Session-page content drawn from this tree: its popups (the place picker) take the session page's theme layer.
    return createPortal(
      <UiPortalContainerProvider value={auxLayerOf(element.ownerDocument) ?? undefined}><SessionUiTheme theme={theme}>
        <AppGivenSection hostKey={slot.hostKey} extensionId={slot.extensionId} api={appsApiOf(slot.hostKey)} machineName={slot.machineName} blocked={slot.blocked} />
      </SessionUiTheme></UiPortalContainerProvider>,
      element,
      key,
    )
  })
}
