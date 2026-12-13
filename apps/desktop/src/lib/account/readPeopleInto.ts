import { askingPeople, type DisplayIdentity, type PeopleAsk } from '../displayIdentity'
import { readDisplayIdentities } from '../identityReadAdapter'
import type { AccountImRepository } from '../imRepository'

/** Read these people's full rows and store them. */
export function readPeopleInto(repository: AccountImRepository, ids: readonly string[]): Promise<DisplayIdentity[]> {
  return askingPeople(sent => readPeopleAs(repository, ids, sent))
}

/** The same, under an ask the caller opened (`askingPeople`). */
export async function readPeopleAs(repository: AccountImRepository, ids: readonly string[], sent: PeopleAsk): Promise<DisplayIdentity[]> {
  const rows = await readDisplayIdentities(ids)
  if (rows.length > 0) await repository.putIdentities(rows, sent)
  return rows
}
