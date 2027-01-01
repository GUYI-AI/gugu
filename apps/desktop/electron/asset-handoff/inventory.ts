import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { HandoffChoice, HandoffSources } from '../../shared/asset-handoff'
import { sameOwner, type personalSources } from './authority'

const id = z.string().min(1).max(256)
const marker = z.string().uuid()
const choice = z.strictObject({ id, revision: marker, action: z.enum(['return', 'upload', 'delete']) })
export const handoffRequest = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('list') }),
  z.strictObject({ action: z.literal('submit'), choices: z.array(choice).min(1) }),
])

export const groupFile = z.object({
  item_id: marker, chat_id: id, device_id: id,
  filename: z.string().min(1).refine(value => !/[/\\\p{Cc}]/u.test(value)),
  size_bytes: z.number().int().nonnegative(), sha256: z.string().regex(/^[a-f0-9]{64}$/),
  updated_at: z.string().min(1),
})
export type GroupFile = z.infer<typeof groupFile>
type Personal = Pick<Awaited<ReturnType<typeof personalSources>>, 'owner' | 'agents'>
type Entry = { action: 'return'; agent: Personal['agents'][number] } | { action: 'upload'; file: GroupFile }

function selected(entry: Entry, choice: HandoffChoice) {
  return entry.action === choice.action &&
    (entry.action === 'upload' ? entry.file.item_id : entry.agent.id) === choice.id
}

/** A local, single-use decision bound to a specific account, membership and revision.
 * A held copy can be shared by multiple publications. Neither its path nor a cache miss
 * proves sole ownership. Until that proof exists no deletion is offered or accepted. */
export function createInventory({ owner, agents }: Personal, files: GroupFile[], now = Date.now()) {
  const entries = new Map<string, Entry>()
  const issue = (entry: Entry) => {
    const revision = randomUUID()
    entries.set(revision, entry)
    return revision
  }
  const sources: HandoffSources = {
    agents: agents.map(agent => ({
      id: agent.id, name: agent.name || agent.id, can_upload: true, can_remove: false,
      revision: issue({ action: 'return', agent }),
    })),
    files: files.filter(file => file.device_id === owner.deviceId).map(file => ({
      id: file.item_id, name: file.filename, revision: issue({ action: 'upload', file }),
    })),
  }
  return {
    sources,
    consume(choices: HandoffChoice[]) {
      const picked = choices.map(choice => {
        const entry = entries.get(choice.revision)
        if (!entry || !selected(entry, choice)) throw new Error('Invalid selection')
        entries.delete(choice.revision)
        return entry
      })
      entries.clear()
      return picked
    },
    current(personal: Personal, entry: Entry, time = Date.now()) {
      if (time < now || time - now > 300_000 || !sameOwner(owner, personal.owner)) return false
      if (entry.action === 'return') {
        return personal.agents.some(row => row.id === entry.agent.id && row.name === entry.agent.name && row.revision === entry.agent.revision)
      }
      return entry.file.device_id === owner.deviceId
    },
  }
}
