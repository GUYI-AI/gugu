import { OwnServerEntry, OwnServerField } from './OwnServer'
import { useOwnServerForm } from './ownServerStore'

/** On the server in use, the address and the way back, for a page that takes this one's place. Not over a signed-in window. */
export function useOwnServerParts(busy: boolean, overWindow?: boolean) {
  const { server, joining } = useOwnServerForm()
  return server && !overWindow ? { address: <OwnServerField locked />, leave: <OwnServerEntry disabled={busy || joining} /> } : undefined
}
