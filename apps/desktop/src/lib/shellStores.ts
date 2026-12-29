// The shell's chat and contacts stores, for the session page's own React root (session/renderer/App.tsx). The two roots
// can be separate module graphs in one document, so they are kept on window, as lib/shellIdentity.ts.
import { useSyncExternalStore } from 'react'
import type { ChatStoreHandle } from '../store/chatContext'
import type { ContactsContextValue } from '../store/contactsContext'
import type { SelectStore } from './selectStore'

type ShellStores = { chat?: ChatStoreHandle; contacts?: SelectStore<ContactsContextValue> }
type Bridge = { stores: ShellStores; listeners: Set<() => void> }

const KEY = '__GUGU_SHELL_STORES__' as const

function bridge(): Bridge {
  const host = window as Window & { [KEY]?: Bridge }
  return host[KEY] ??= { stores: {}, listeners: new Set() }
}

export function publishShellStores(next: ShellStores): void {
  const target = bridge()
  target.stores = { ...target.stores, ...next }
  for (const listener of target.listeners) listener()
}

function subscribe(listener: () => void): () => void {
  const { listeners } = bridge()
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function useShellStores(): ShellStores {
  return useSyncExternalStore(subscribe, () => bridge().stores)
}
