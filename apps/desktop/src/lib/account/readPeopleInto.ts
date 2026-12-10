import { cellsToWrite, identityFromRow, profileFromRow, type DisplayIdentity } from '../displayIdentity'
import { readDisplayIdentities } from '../identityReadAdapter'
import { imSelectors, type AccountImRepository } from '../imRepository'

/** Read these people's full rows and store them, over what was held when the read went out (@@@people-read-order). */
export async function readPeopleInto(repository: AccountImRepository, ids: readonly string[], reader: string): Promise<DisplayIdentity[]> {
  const held = () => {
    const snapshot = repository.snapshot()
    const identities = imSelectors.identitiesById(snapshot), profiles = imSelectors.profilesById(snapshot)
    return (id: string) => ({ identity: identities[id], profile: profiles[id] })
  }
  const before = held()
  const rows = await readDisplayIdentities(ids, reader)
  if (rows.length > 0) await repository.putIdentities(() => {
    const now = held()
    return rows.map((row) => cellsToWrite({ identity: identityFromRow(row), profile: profileFromRow(row) }, before(row.id), now(row.id)))
  })
  return rows
}
