import { useEffect, useSyncExternalStore } from 'react'
import { readIdentityDirectoryBridge } from '../identityDirectoryBridge'

const noopSubscribe = () => () => {}

/** Group tiles carry ids, not identity types. Read the host's existing directory, without another cache. */
export function useAvatarIdentity(id: string) {
  const bridge = readIdentityDirectoryBridge()
  const identity = useSyncExternalStore(
    bridge?.subscribe ?? noopSubscribe,
    () => bridge?.getSnapshot()?.[id] ?? null,
    () => null,
  )
  useEffect(() => {
    if (id && !identity) bridge?.ensure([id])
  }, [bridge, id, identity])
  return identity
}
