import { useState, useSyncExternalStore, type MutableRefObject } from 'react'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { upsertChatRow } from '@gugu/core/shared/ui/chatModels'
import { putChatRows, type AccountImRepository } from '../lib/imRepository'
import { rendererLogger } from '@/lib/log'
import { patchChatRows } from './chatRealtimeMutations'

const log = rendererLogger('chat-list')

/** A change this device makes to the list before the server says it (@@@one-list-writer). */
export type ListPatch =
  /** Fields of one row; `when` decides on the row as it is when the patch lands (a rollback only undoes its own write). */
  | { kind: 'row'; chatId: string; partial: Partial<ChatItem>; when?: (chat: ChatItem) => boolean }
  /** A conversation I know exists before the server lists it (an optimistic row): shown, never stored (#3661). */
  | { kind: 'add'; row: ChatItem }
  /** A conversation I took out of my list: gone from memory and from the stored list. */
  | { kind: 'remove'; chatId: string }

export type ChatListWriter = {
  /** A publication's rows for this account (the projection's, merged with what this device holds); `local` are the
   * rows it changed on this device alone (an on-screen read), stored as a patch is. */
  accept: (accountId: string, rows: ChatItem[], local?: readonly ChatItem[]) => void
  /** The stored list, painted before any read (@@@durable-snapshot). */
  paint: (rows: ChatItem[]) => void
  /** No account: no rows. */
  clear: () => void
  patch: (change: ListPatch) => void
}

/**
 * @@@one-list-writer — the conversation list has one writer, this one: a publication (`accept`), the stored list before
 * any read (`paint`), no account (`clear`), and every change this device makes before the server says it (`patch`).
 * A patched row is stored at once, so a read I make offline is still read after a restart. Against the server's later
 * rows a patch holds by value only (mergeFetchedChatRow): read state by its version, pin and mute by the settings
 * version, my sent message's preview by next_message_seq.
 */
export function createChatList(repositoryRef: MutableRefObject<AccountImRepository | null>) {
  let rows: ChatItem[] = []
  const listeners = new Set<() => void>()
  const set = (next: ChatItem[]) => {
    if (Object.is(rows, next)) return
    rows = next
    for (const listener of listeners) listener()
  }
  const store = (changed: readonly ChatItem[], removed: readonly string[]) => {
    const repository = repositoryRef.current
    if (!repository || (changed.length === 0 && removed.length === 0)) return
    void putChatRows(repository, changed, removed)
      .catch((error: unknown) => log.error({ error, rows: changed.length, removed: removed.length }, 'storing a list change failed'))
  }
  const writer: ChatListWriter = {
    accept: (accountId, next, local = []) => {
      if (repositoryRef.current?.accountId !== accountId) return
      set(next)
      store(local, [])
    },
    paint: set,
    clear: () => set([]),
    patch: (change) => {
      if (change.kind === 'add') return set(upsertChatRow(rows, change.row))
      if (change.kind === 'remove') {
        set(rows.filter(chat => chat.id !== change.chatId))
        return store([], [change.chatId])
      }
      const next = patchChatRows(rows, change.chatId, change.partial, change.when)
      if (next === rows) return
      set(next)
      store(next.filter(chat => chat.id === change.chatId), [])
    },
  }
  return {
    ref: { get current() { return rows } } as { readonly current: ChatItem[] },
    writer,
    getSnapshot: () => rows,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}

/** The list React draws, the ref every reader reads, and its one writer. */
export function useChatList(repositoryRef: MutableRefObject<AccountImRepository | null>): readonly [ChatItem[], { readonly current: ChatItem[] }, ChatListWriter] {
  const [state] = useState(() => createChatList(repositoryRef))
  const rows = useSyncExternalStore(state.subscribe, state.getSnapshot, state.getSnapshot)
  return [rows, state.ref, state.writer]
}
