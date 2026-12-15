import { askPeople, type DisplayIdentity } from './displayIdentity'
import { readOwnedDisplayIdentities } from './identityReadAdapter'
import { openedImRepository } from './imRepository'
import { replica, type Replica } from './replica'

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

/** A change told with its value goes into the value held; a read on its way may predate the change, so it is asked once more. */
export function tell<V>(model: Replica<[], V>, change: (held: V) => V): void {
  if (model.isFetching()) void model.refresh()
  else model.at().set((held) => held && change(held))
}

/** These people were read by id (`rows`: who answered): mine and in use are in the list, the rest of those asked are not. */
export function placeOwnedAgents(owner: string, asked: readonly string[], rows: readonly DisplayIdentity[]): void {
  const mine = rows.filter((row) => row.type === 'agent' && row.owner_user_id === owner && !row.removed_at && !row.session_archived_at).map((row) => row.id)
  tell(ownedAgents, (held) => [...held.filter((id) => mine.includes(id) || !asked.includes(id)), ...mine.filter((id) => !held.includes(id))])
}
