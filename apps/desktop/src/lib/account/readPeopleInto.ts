import { askPeople, type DisplayIdentity } from '../displayIdentity'
import { readDisplayIdentities } from '../identityReadAdapter'
import type { AccountImRepository } from '../imRepository'

/** Read these people's full rows and store them. */
export async function readPeopleInto(repository: AccountImRepository, ids: readonly string[]): Promise<DisplayIdentity[]> {
  const sent = askPeople()
  const rows = await readDisplayIdentities(ids)
  if (rows.length > 0) await repository.putIdentities(rows, sent)
  return rows
}
