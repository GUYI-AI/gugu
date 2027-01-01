import { useEffect, useMemo, useSyncExternalStore } from 'react'
import type { Identity } from '../displayIdentity'
import { readIdentityDirectoryBridge } from '../identityDirectoryBridge'
import { useSelect } from '../selectStore'

const noopSubscribe = () => () => {}

/** Group tiles carry ids, not identity types. Read the host's existing directory, without another cache. `ask: false`: only what it holds. */
export function useAvatarIdentity(id: string, { ask = true }: { ask?: boolean } = {}) {
  const bridge = readIdentityDirectoryBridge()
  const identity = useSyncExternalStore(
    bridge?.subscribe ?? noopSubscribe,
    () => bridge?.getSnapshot()?.[id] ?? null,
    () => null,
  )
  useEffect(() => {
    if (ask && id && !identity) bridge?.ensure([id])
  }, [ask, bridge, id, identity])
  return identity
}

/** The same for several people, in the order asked; null: not known yet. */
export function useAvatarIdentities(ids: readonly string[]): readonly (Identity | null)[] {
  const bridge = readIdentityDirectoryBridge()
  const directory = useMemo(() => ({ get: () => bridge?.getSnapshot() ?? null, subscribe: bridge?.subscribe ?? noopSubscribe }), [bridge])
  const people = useSelect(directory, snapshot => ids.map(id => snapshot?.[id] ?? null))
  useEffect(() => {
    const unknown = ids.filter((_, index) => !people[index])
    if (unknown.length) bridge?.ensure(unknown)
  }, [bridge, ids, people])
  return people
}
