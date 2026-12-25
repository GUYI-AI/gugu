import { UI_EVENTS } from '@/lib/uiEvents'

/** Every phone permission entry targets the single My → Permissions page. `onReturn` runs when the person backs out of it. */
export function openPhonePermissions(onReturn?: () => void): void {
  window.dispatchEvent(new CustomEvent(UI_EVENTS.openSettings, { detail: { section: 'permissions', onReturn } }))
}
