import { APP_SHOW_SESSION_EVENT } from '@/session/shared/extensions/app-runtime-protocol'
import { directoryDevices, directoryRows, liveDeviceSessions } from '@/session/renderer/lib/remote-sessions/session-directory'

/** Carry this route's entry, never a global last-opened room. Only account directory sessions can open. */
export function openPhoneSidebarSession(sessionId: string, innerSidebarEntry?: string): boolean {
  const row = directoryRows(directoryDevices(), liveDeviceSessions()).find(row => row.session.conversationId === sessionId)
  if (!row) return false
  window.dispatchEvent(new CustomEvent(APP_SHOW_SESSION_EVENT, { detail: { ...row, innerSidebarEntry } }))
  return true
}

/** A group's folder row (设备与文件夹): the 「文件夹」 page, at that machine's folder; back returns to the row. */
export function openPhoneFolder(deviceId: string, folder: string): void {
  window.dispatchEvent(new CustomEvent(APP_SHOW_SESSION_EVENT, { detail: { deviceId, folder } }))
}
