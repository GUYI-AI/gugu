import { readSignal, replica } from '../replica'
import type { ParsedAttachment } from '@gugu/core/shared/ui/attachmentModels'
import { prepareSticker } from './customStickerImage'
import { StickerLibraryError, type ChatStickerAnchor, type StickerLibraryCursor, type StickerLibraryView } from './stickerLibraryModels'
import { listStickerPage, stageStickerFile, stickerOverview } from './stickerLibraryRepository'
import { readStickerSource } from './stickerSourceRepository'

function checkedOwner(owner: string, expected: string) {
  if (owner !== expected) throw new StickerLibraryError('revoked')
  return owner
}

export const libraryOverview = replica({
  name: 'personalStickerOverview',
  scope: 'account',
  keep: 0,
  networkMode: 'always',
  read: async (owner, expected: string) => stickerOverview(checkedOwner(owner, expected), readSignal()),
})

export function stickerCursorKey(cursor: StickerLibraryCursor | null) {
  return cursor ? JSON.stringify([cursor.beforeAt, cursor.beforeId]) : null
}

function readCursor(key: string | null): StickerLibraryCursor | null {
  if (!key) return null
  const parsed = JSON.parse(key) as [string, string]
  return { beforeAt: parsed[0], beforeId: parsed[1] }
}

export const libraryPage = replica({
  name: 'personalStickerPage',
  scope: 'account',
  keep: 0,
  networkMode: 'always',
  read: async (owner, expected: string, view: StickerLibraryView, collectionId: string | null, query: string, cursor: string | null) =>
    listStickerPage(checkedOwner(owner, expected), { view, collectionId, query }, readCursor(cursor), readSignal()),
})

export const libraryImage = replica({
  name: 'personalStickerImage',
  scope: 'account',
  keep: 0, // Original-sized normalized File belongs only to its live preview, never persisted.
  networkMode: 'always',
  read: async (owner, expected: string, id: string) => stageStickerFile(checkedOwner(owner, expected), id, readSignal()),
})

export const messageStickerSnapshot = replica({
  name: 'messageStickerSnapshot',
  scope: 'account',
  keep: 0,
  networkMode: 'always',
  read: async (owner, expected: string, anchor: ChatStickerAnchor, fileName: string, mimeType: string, source: ParsedAttachment['source']) => {
    const signal = readSignal()
    const meta: ParsedAttachment = { kind: 'image', fileName, mimeType, source, sizeBytes: 0 }
    const snapshot = await readStickerSource(checkedOwner(owner, expected), anchor, meta, signal)
    const prepared = await prepareSticker(snapshot.file)
    signal.throwIfAborted()
    return { ...snapshot, preview: prepared.thumbnail }
  },
})
