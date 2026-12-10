import { useCallback, useEffect } from 'react'

/** The sidebar and outside navigation share the same existing Requests destination. */
export function useContactsRequestRoute(
  onRequestsOpened: (() => void) | undefined,
  setQuery: (value: string) => void,
  finishSelection: () => void,
  setSelectedNav: (value: 'new_friends') => void,
  closeDetail: () => void,
): () => void {
  const selectNewFriends = useCallback(() => {
    setQuery('')
    finishSelection()
    setSelectedNav('new_friends')
    closeDetail()
  }, [setQuery, finishSelection, setSelectedNav, closeDetail])
  useEffect(() => {
    if (!onRequestsOpened) return
    selectNewFriends()
    onRequestsOpened()
  }, [onRequestsOpened, selectNewFriends])
  return selectNewFriends
}
