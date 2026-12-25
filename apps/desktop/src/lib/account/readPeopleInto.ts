import { askPeople, type DisplayIdentity } from '../displayIdentity'
import { readDisplayIdentities } from '../identityReadAdapter'
import type { AccountImRepository } from '../imRepository'

const reading = new Map<string, number>()
/** A read of this person is under way: its answer, not an event's row (maybe older), fills their empty cell. */
export const isBeingRead = (id: string): boolean => reading.has(id)

/** Read these people's full rows and store them. */
export async function readPeopleInto(repository: AccountImRepository, ids: readonly string[]): Promise<DisplayIdentity[]> {
  const sent = askPeople()
  for (const id of ids) reading.set(id, (reading.get(id) ?? 0) + 1)
  try {
    const rows = await readDisplayIdentities(ids)
    if (rows.length > 0) await repository.putIdentities(rows, sent)
    return rows
  } finally { for (const id of ids) { const left = reading.get(id)! - 1; if (left) reading.set(id, left); else reading.delete(id) } }
}
