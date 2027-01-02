import { useEffect, useSyncExternalStore } from 'react'
import { readIdentityDirectoryBridge } from '../account/identityDirectoryBridge'

/**
 * @@@open-to-me — whether this account may open an identity's private chat. A person: anyone but myself. An agent: the
 * server's answer, `openable` as identity.directory reads it (hooks.agent_access), never a comparison of owners here. Not
 * read yet is no. Every「发消息」and every open-this-identity asks this.
 */
export function canOpenPrivateChat(identity: { id: string; type?: string; openable?: boolean } | null | undefined,
  selfId: string | null | undefined): boolean {
  return !!identity && !!selfId && identity.id !== selfId && (identity.type !== 'agent' || identity.openable === true)
}

/** `openable` as the full row held for `id` says it. */
export const heldOpenable = (id: string): boolean | undefined => readIdentityDirectoryBridge()?.getProfiles()?.[id]?.openable

/** The same for a surface that holds no full row: kept current, and the row asked for. `agentId` '' asks nothing. */
export function useOpenable(agentId: string): boolean | undefined {
  const bridge = readIdentityDirectoryBridge()
  const profile = useSyncExternalStore(bridge?.subscribe ?? unsubscribed, () => bridge?.getProfiles()?.[agentId], () => undefined)
  useEffect(() => {
    if (agentId && profile?.openable === undefined) bridge?.ensure([agentId])
  }, [bridge, agentId, profile])
  return profile?.openable
}
const unsubscribed = () => () => {}
