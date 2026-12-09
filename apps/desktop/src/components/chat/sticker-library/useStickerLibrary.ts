import { useState } from 'react'
import { useDebounce } from '@renderer/lib/hooks/useDebounce'
import { refreshFailure, useReplica, useReplicaFetching, valueOf } from '@/lib/replica'
import { stickerLibraryFault, type StickerLibraryFilter } from '@/lib/stickers/stickerLibraryModels'
import { libraryOverview, libraryPage, stickerCursorKey } from '@/lib/stickers/stickerLibraryReplicas'

type PagePath = { base: string; cursors: (string | null)[] }

export function useStickerLibrary(userId: string, filter: StickerLibraryFilter) {
  const query = useDebounce(filter.query, 180)
  const overviewRead = useReplica(libraryOverview, [userId])
  const matching = filter.query === query
  const args = [userId, filter.view, filter.collectionId, query.trim()] as const
  const base = JSON.stringify(args)
  const [path, setPath] = useState<PagePath>()
  const cursors = path?.base === base ? path.cursors : [null]
  const cursor = cursors.at(-1) ?? null
  const actual = matching ? [...args, cursor] as [...typeof args, string | null] : null
  const read = useReplica(libraryPage, actual)
  const showingRead = useReplicaFetching(libraryPage, actual)
  const syncingOverview = useReplicaFetching(libraryOverview, [userId])
  const overview = valueOf(overviewRead)
  const page = valueOf(read)
  const error = refreshFailure(overviewRead) ?? refreshFailure(read)
  const next = stickerCursorKey(page?.next ?? null)
  return {
    overview, page, busy: !matching || showingRead || syncingOverview || read.state === 'unknown' || overviewRead.state === 'unknown',
    fault: error ? stickerLibraryFault(error) : undefined,
    pageNumber: cursors.length,
    first: () => setPath(undefined),
    next: next ? () => setPath({ base, cursors: [...cursors, next] }) : undefined,
    previous: cursors.length > 1 ? () => setPath({ base, cursors: cursors.slice(0, -1) }) : undefined,
    refresh: (position: 'first' | 'current' = 'first') => {
      // Keep position after non-ordering edits; reset cursor history for refresh or changes which can affect membership.
      if (position === 'first') setPath(undefined)
      void libraryOverview.refresh(userId)
      void libraryPage.refresh(...args, position === 'first' ? null : cursor)
    },
  }
}
