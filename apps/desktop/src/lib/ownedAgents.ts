import { serverNow } from '@gugu/core/shared/serverClock'
import { askPeople, type DisplayIdentity } from './displayIdentity'
import { readEverOwnedAgent, readOwnedDisplayIdentities } from './identityReadAdapter'
import { openedImRepository } from './imRepository'
import { refreshFailure, replica, useReplica, valueOf, type Replica } from './replica'
import { getRendererSession } from './sessionPublication'

/** My agents in use, each with their row held. One that changed is read by its id and put in its place (`placeOwnedAgents`). */
export const ownedAgents = replica({
  name: 'ownedAgents',
  scope: 'account',
  fresh: Infinity,
  toldBy: 'log',
  read: async (owner: string): Promise<string[]> => {
    const sent = askPeople()
    const agents = await readOwnedDisplayIdentities(owner)
    await (await openedImRepository(owner)).putIdentities(agents, sent)
    return agents.map((row) => row.id)
  },
})

/** Did I ever have an agent, removed and archived ones included. Yes stays yes; `always`: with no network it fails instead of waiting. */
const everOwnedAgent = replica({
  name: 'everOwnedAgent',
  scope: 'account',
  fresh: Infinity,
  networkMode: 'always',
  persist: { maxBytes: 200, maxEntries: 1 },
  read: (owner: string) => readEverOwnedAgent(owner),
})

const NEW_ACCOUNT_MS = 30 * 24 * 3600_000

/**
 * Is this account new: signed up less than 30 days ago, `listEmpty` (its list is read and has nothing), and it never had
 * an agent. null: not known yet. The age is for those whose agents left no row (removed before removal kept it, or none
 * was ever made for their conversations). What cannot be read is a no, and a no agent kept from the last run is asked
 * again: nobody whose agents are archived, removed or out of reach is taken for new. Asked while the list is still being
 * read too, so that a no comes at once.
 */
export function useNewAccount(listEmpty: boolean | null): boolean | null {
  const signedUp = Date.parse(getRendererSession()?.user.created_at ?? '')
  const maybe = listEmpty !== false && serverNow() - signedUp < NEW_ACCOUNT_MS
  const reading = useReplica(everOwnedAgent, maybe ? [] : null)
  if (!maybe || valueOf(reading) === true || refreshFailure(reading)) return false
  return listEmpty && reading.state === 'value' && !reading.stale ? true : null
}

/** A change told with its value goes into the value held; a read on its way may predate the change, so it is asked once more. */
export function tell<V>(model: Replica<[], V>, change: (held: V) => V): void {
  if (model.isFetching()) void model.refresh()
  else model.at().set((held) => held && change(held))
}

/** These people were read by id (`rows`: who answered): mine and in use are in the list, the rest of those asked are not. */
export function placeOwnedAgents(owner: string, asked: readonly string[], rows: readonly DisplayIdentity[]): void {
  const owned = rows.filter((row) => row.type === 'agent' && row.owner_user_id === owner)
  if (owned.length) everOwnedAgent.at().set(true)
  // Of an agent made and removed while this device slept, only the removal is told, and not whose it was.
  else if (!rows.length && everOwnedAgent.peekValue() === false) void everOwnedAgent.refresh()
  const mine = owned.filter((row) => !row.removed_at && !row.session_archived_at).map((row) => row.id)
  tell(ownedAgents, (held) => [...held.filter((id) => mine.includes(id) || !asked.includes(id)), ...mine.filter((id) => !held.includes(id))])
}
