import { readSignal, replica, replicaAccount } from '../replica'
import { StickerLibraryError, type StickerLibraryCursor, type StickerLibraryItem } from './stickerLibraryModels'
import { listStickerPage } from './stickerLibraryRepository'

export const stickerCursorKey = (cursor: StickerLibraryCursor | null) =>
  cursor ? JSON.stringify([cursor.beforeAt, cursor.beforeId]) : null

function cursorOf(key: string | null): StickerLibraryCursor | null {
  if (!key) return null
  const [beforeAt, beforeId] = JSON.parse(key) as [string, string]
  return { beforeAt, beforeId }
}

/** The server owns the order and membership; page blobs exist only for the open account-scoped view. */
export const stickerLibraryPage = replica({
  name: 'personalStickerPage', scope: 'account', keep: 0, fresh: 0, networkMode: 'always',
  read: async (owner, expected: string, view: 'recent' | 'all', query: string, cursor: string | null) => {
    if (owner !== expected) throw new StickerLibraryError('revoked')
    return listStickerPage(owner, { view, collectionId: null, query }, cursorOf(cursor), readSignal())
  },
})

export const refreshStickerLibrary = (owner: string) => {
  if (replicaAccount().id === owner) void stickerLibraryPage.refresh(owner)
}

/** A confirmed write updates the shown rows now; an authoritative refresh reconciles cursors/order. */
export function applyStickerChange(owner: string, item: StickerLibraryItem, operation: 'rename' | 'delete' | 'first', name?: string) {
  if (replicaAccount().id !== owner) return
  for (const { args, reading } of stickerLibraryPage.entries(owner)) {
    if (reading.state !== 'value') continue
    if (operation === 'first') {
      if (args[1] === 'recent' && !args[2] && !args[3])
        stickerLibraryPage.at(...args).set({ ...reading.value, items: [item, ...reading.value.items.filter(row => row.id !== item.id)] })
      continue
    }
    const items = operation === 'delete' ? reading.value.items.filter(row => row.id !== item.id)
      : reading.value.items.map(row => row.id === item.id ? { ...row, name: name ?? row.name, revision: row.revision + 1 } : row)
    stickerLibraryPage.at(...args).set({ ...reading.value, items })
  }
  refreshStickerLibrary(owner)
}
