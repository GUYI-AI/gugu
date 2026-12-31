import { edition } from '@gugu/edition/renderer'
import type { MarketShelf, ShelfKind } from '../../../edition-api/contract/renderer'

const none = (): MarketShelf | null => null

/** The extra shelf beside the market's own; null for an account that has none. */
export function useMarketShelf(): MarketShelf | null {
  // Read at render: an edition's own pages reach this module while the edition is still loading.
  const useShelf = edition.shell.useMarketShelf ?? none
  return useShelf()
}

/** Said in place of the market's install button when this account installs from its own shelf only; null: it installs. */
export function useMarketClosed(kind: ShelfKind, id: string): string | null {
  const only = useMarketShelf()?.only
  return only && !only.allows(kind, id) ? only.label : null
}
