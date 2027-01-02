import { useEffect, useMemo } from 'react'
import { contactCategories } from '../contactCategories'
import { onAccountChange, useReplica, valueOf } from '../replica'
import { categoryFilterKey, clearSidebarCategory, isCategoryFilter, useSidebarFilterKeys } from './sidebarChatsBridge'

// Only the choice belongs to the window. Resolve it against the account's live directory once per change.
onAccountChange(() => clearSidebarCategory())

export function useSidebarFilters(menuOpen = false) {
  const keys = useSidebarFilterKeys()
  const selected = keys.find(isCategoryFilter)
  const categories = valueOf(useReplica(contactCategories, menuOpen || selected ? [] : null))
  const category = categories?.find(row => categoryFilterKey(row.id) === selected)
  useEffect(() => {
    if (selected && categories && !category) clearSidebarCategory(selected)
  }, [selected, categories, category])
  const filters = useMemo(() => keys.map(key => isCategoryFilter(key) ? new Set(category?.members) : key), [keys, category])
  return { keys, categories, filters }
}
