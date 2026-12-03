// Who is signed in, as the shell knows it, for the session page's React root. The two roots share one document but no
// context, so the shell publishes this on window (same form as identityDirectoryBridge: one object, getSnapshot /
// subscribe). Only the shell installs it (ShellIdentityHost); the session page reads it, ❌ installs its own copy.
import { useSyncExternalStore } from 'react'

export type ShellRetiredAssistant = { id: string; display_name: string; avatar: string | null }

export type ShellIdentity = {
  ownerId: string | null
  ownerName: string | null
  ownerAvatar: string | null
  /**
   * The account's retired personal assistant (lib/retiredAssistant.ts), as read: `found` with it, `none` (never had one),
   * `loading`, or `unreadable` (≠ none). Its own sessions stay out of the task area while it exists.
   */
  retiredAssistant: ShellRetiredAssistant | null
  retiredAssistantState: 'found' | 'loading' | 'none' | 'unreadable'
  /** The person's chat with it (null until read): every old route to the assistant opens this chat. */
  retiredAssistantChatId: string | null
}

export interface ShellIdentityBridge {
  getSnapshot(): ShellIdentity | null
  subscribe(listener: () => void): () => void
}

const KEY = '__GUGU_SHELL_IDENTITY__' as const
type BridgeWindow = Window & { [KEY]?: ShellIdentityBridge }

let current: ShellIdentity | null = null
const listeners = new Set<() => void>()
const bridge: ShellIdentityBridge = {
  getSnapshot: () => current,
  subscribe: (listener) => {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  },
}

/** Shell: install the bridge (idempotent). */
export function installShellIdentityBridge(w: Window = window): void {
  const target = w as BridgeWindow
  if (target[KEY] !== bridge) target[KEY] = bridge
}

/** Shell: publish the current identity (no notification when nothing changed). */
export function publishShellIdentity(next: ShellIdentity): void {
  if (current && JSON.stringify(current) === JSON.stringify(next)) return
  current = next
  for (const listener of listeners) listener()
}

/** Either root: the window's bridge; null before the shell installed it. */
export function readShellIdentityBridge(w: Window | undefined = typeof window === 'undefined' ? undefined : window): ShellIdentityBridge | null {
  return w ? (w as BridgeWindow)[KEY] ?? null : null
}

/** The shell's published identity, following it; null before the shell published one. */
export function useShellIdentity(): ShellIdentity | null {
  const bridge = readShellIdentityBridge()
  return useSyncExternalStore(
    (listener) => bridge?.subscribe(listener) ?? (() => undefined),
    () => bridge?.getSnapshot() ?? null,
  )
}
