import type { ContactUser, FriendRequest } from '@gugu/core/shared/types/contacts'
import { anySignal } from '@gugu/core/shared/anySignal'
import { currentAuthSessionSignal } from './authSessionLoss'
import { contactsService } from './contacts'
import { listGroupInvitations, type GroupInvitation } from './groupInvitations'
import { listManagedGroupJoinRequests, type ManagedGroupJoinRequest } from './groupJoinRequests'
import { joinRequestIdentityIds } from './groupAgentJoin'
import { askPeople } from './displayIdentity'
import { readDisplayIdentities, readRequiredDisplayIdentities } from './identityReadAdapter'
import { openedImRepository } from './imRepository'
import { replica, type Replica } from './replica'

/**
 * The contacts domain's lists (@@@client-state-model, PR 2): one replica each, account scope, not kept across restarts
 * (they grow with the account). Each read publishes the identities it names into the IM library before it answers, so a
 * row is never shown without its identity.
 * @@@journal-fed — a list the account log keeps current (store/contacts: its events; `toldBy: 'log'`: a skipped stretch)
 * is `fresh: Infinity`, as the devices model: one more surface showing it reads nothing. Each request of the server has one
 * model: a surface that asks whether one person is a friend does not read every friend's row.
 */
/** The people these rows name, each of whom must be there (a row of one who is not cannot be drawn). */
async function readRequiredPeople(owner: string, ids: readonly string[]): Promise<void> {
  const sent = askPeople()
  await (await openedImRepository(owner)).putIdentities(await readRequiredDisplayIdentities(ids), sent)
}

/** My friends' ids. Whether one person is a friend is asked of this: ❌ the rows of all of them. */
export const friendIds = replica({
  name: 'friendIds',
  scope: 'account',
  fresh: Infinity,
  toldBy: 'log',
  read: (owner: string): Promise<string[]> => contactsService.getFriendIds(owner),
})

/** The people among my friends, each with their row held: read by a surface that lists them all. */
export const friends = replica({
  name: 'friends',
  scope: 'account',
  fresh: Infinity,
  toldBy: 'log',
  read: async (owner: string): Promise<string[]> => {
    const ids = await friendIds.fetch()
    const sent = askPeople()
    // Legacy Agent-human friendship rows are intentionally not migrated or treated as contacts.
    const people = (await readDisplayIdentities(ids)).filter((row) => row.type === 'human')
    await (await openedImRepository(owner)).putIdentities(people, sent)
    return people.map((row) => row.id)
  },
})

/** What I call people, by their id; someone left out has no name of mine. */
export const contactAliases = replica({
  name: 'contactAliases',
  scope: 'account',
  fresh: Infinity,
  toldBy: 'log',
  read: (owner: string): Promise<Record<string, string | null>> => contactsService.getContactAliases(owner),
})

/** One person's profile, asked for by a surface that cannot draw without it: held by the IM library once read (@@@contact-profile). */
export const personProfile = replica({
  name: 'personProfile',
  scope: 'account',
  keep: 0,
  read: async (owner: string, id: string): Promise<true> => {
    await readRequiredPeople(owner, [id])
    return true
  },
})

async function readFriendRequests(owner: string, signal: AbortSignal) {
  const [pending, decided] = await Promise.all([contactsService.getPendingRequests(), contactsService.getDecidedRequests(owner)])
  signal.throwIfAborted()
  const ids = [...pending, ...decided].flatMap(request => [request.sender_id, request.receiver_id])
  const sent = askPeople()
  // A refusal from a list still takes precedence over a missing identity, even when the identity read finishes first.
  const [people] = await Promise.allSettled([readRequiredDisplayIdentities(ids, signal)])
  return { pending, decided, people, sent }
}

/**
 * Every request of 「新的请求」 that is mine to see: what waits for an answer, mine or theirs (friend requests both ways),
 * the latest already answered (both ways), and the group invitations. The badge counts the waiting ones. Read with the
 * account and again on its request events, like the rest of the journal-fed lists: opening the page reads nothing.
 */
export const contactRequests = replica({
  name: 'contactRequests',
  scope: 'account',
  fresh: Infinity,
  toldBy: 'log',
  read: async (owner: string): Promise<{ pending: FriendRequest[]; decided: FriendRequest[]; invitations: GroupInvitation[] }> => {
    // Invitations name their own people. Read the friends' identities independently, but publish only a complete inbox.
    const stop = new AbortController()
    const signal = anySignal([currentAuthSessionSignal(), stop.signal])
    const [{ pending, decided, people, sent }, invitations] = await Promise.all([
      readFriendRequests(owner, signal), listGroupInvitations(),
    ]).catch(error => { stop.abort(); throw error })
    signal.throwIfAborted()
    if (people.status === 'rejected') throw people.reason
    const repository = await openedImRepository(owner)
    signal.throwIfAborted()
    await repository.putIdentities(people.value, sent)
    return { pending, decided, invitations }
  },
})

/**
 * @@@6418 Join requests to the groups this account manages. Keyed by those groups (sorted ids): a group gained or lost
 * reads again; another field of the same groups does not.
 */
export const groupJoinRequests = replica({
  name: 'groupJoinRequests',
  scope: 'account',
  fresh: Infinity,
  toldBy: 'log',
  keep: 60_000,
  read: async (owner: string, _managedGroups: string): Promise<ManagedGroupJoinRequest[]> => {
    const rows = await listManagedGroupJoinRequests()
    if (rows.length) await readRequiredPeople(owner, joinRequestIdentityIds(rows))
    return rows
  },
})

/** The people a search in 「添加联系人」 found; held only while shown (`keep: 0`): ❌ the last search's hits on the next opening. */
export const userSearch = replica({
  name: 'userSearch',
  scope: 'account',
  keep: 0,
  read: async (owner: string, query: string): Promise<ContactUser[]> => {
    const sent = askPeople()
    const found = await contactsService.searchUsers(query)
    await (await openedImRepository(owner)).putIdentities(found, sent)
    // Contacts are added between people: an agent is reached through its owner.
    return found.filter((user) => user.type !== 'agent')
  },
})

/**
 * Read again for an event that must be consumed: rejects when the read fails, so the account revision coordinator keeps
 * the event and retries it (a plain `refresh` resolves either way). One nobody shows is only marked, and fails no event.
 */
export async function refreshStrictly<A extends unknown[], V>(model: Replica<A, V>, ...args: A): Promise<void> {
  await model.refresh(...args)
  if (!model.isShown(...args)) return
  const reading = model.peek(...args)
  if (reading.state === 'error') throw reading.error
  if (reading.state === 'value' && reading.error) throw reading.error
}
