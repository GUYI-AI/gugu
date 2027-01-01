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

/** Whom rows drawn in one moment do not know is one question, not one per row. */
const unknown = new Set<string>()
function askTogether(ids: readonly string[]): void {
  if (ids.length && !unknown.size) setTimeout(() => {
    const asked = [...unknown]
    unknown.clear()
    readIdentityDirectoryBridge()?.ensure(asked)
  }, 50)
  for (const id of ids) unknown.add(id)
}

/** The same for several people, in the order asked; null: not known yet. */
export function useAvatarIdentities(ids: readonly string[]): readonly (Identity | null)[] {
  const bridge = readIdentityDirectoryBridge()
  const directory = useMemo(() => ({ get: () => bridge?.getSnapshot() ?? null, subscribe: bridge?.subscribe ?? noopSubscribe }), [bridge])
  const people = useSelect(directory, snapshot => ids.map(id => snapshot?.[id] ?? null))
  useEffect(() => askTogether(ids.filter((_, index) => !people[index])), [ids, people])
  return people
}
