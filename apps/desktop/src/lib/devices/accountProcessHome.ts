// The signed-in account's process on this computer, as a machine: its device is reached over the local
// link (the window main process connects to its attach socket), as a remote SSH machine is over its link. Read once from
// main, then each change it pushes; none in the phone or web shell, or while the window runs its accounts itself.
import { ACCOUNT_PROCESS_HOME_CHANNEL } from '../../../shared/account-process-mode'

export type AccountProcessHome = { accountId: string; deviceId: string }

type ElectronBridge = {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>
  eventOn(channel: string, cb: (data: unknown) => void): () => void
}

let home: AccountProcessHome | null = null
let watched = false
const listeners = new Set<() => void>()

function bridge(): ElectronBridge | null {
  if (typeof window === 'undefined') return null
  return (window as unknown as { electronAPI?: ElectronBridge }).electronAPI ?? null
}

function set(next: AccountProcessHome | null): void {
  if (next?.accountId === home?.accountId && next?.deviceId === home?.deviceId) return
  home = next
  for (const listener of [...listeners]) listener()
}

function watch(): void {
  const electron = bridge()
  if (watched || !electron) return
  watched = true
  // The pushed change wins over the first read: a read answered before a change must not undo it.
  let pushed = false
  electron.eventOn(ACCOUNT_PROCESS_HOME_CHANNEL, (data) => {
    pushed = true
    set(data as AccountProcessHome | null)
  })
  void electron.invoke(ACCOUNT_PROCESS_HOME_CHANNEL).then((data) => {
    if (!pushed) set(data as AccountProcessHome | null)
  })
}

/** Whether `deviceId` is the signed-in account's process on this computer. */
export function isAccountProcessHome(deviceId: string): boolean {
  watch()
  return home?.deviceId === deviceId
}

/** The device of the signed-in account's process once it serves (account-process-host-bridge.ts reaches it). */
export const accountProcessHome = {
  deviceId(): string | null {
    watch()
    return home?.deviceId ?? null
  },
  subscribe: (listener: () => void): (() => void) => subscribeAccountProcessHome(listener),
}

export function subscribeAccountProcessHome(listener: () => void): () => void {
  watch()
  listeners.add(listener)
  return () => listeners.delete(listener)
}
