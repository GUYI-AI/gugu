import type { ContactGroup, ContactUser, FriendRequest } from '@gugu/core/shared/types/contacts'
import { contactsService } from './contacts'
import { listGroupInvitations, type GroupInvitation } from './groupInvitations'
import { listManagedGroupJoinRequests, type ManagedGroupJoinRequest } from './groupJoinRequests'
import { joinRequestIdentityIds } from './groupAgentJoin'
import { askPeople } from './displayIdentity'
import { readRequiredDisplayIdentities } from './identityReadAdapter'
import { openedImRepository } from './imRepository'
import { replica, type Replica } from './replica'

/**
 * The contacts domain's lists (@@@client-state-model, PR 2): one replica each, account scope, not kept across restarts
 * (they grow with the account). Each read publishes the identities it names into the IM library before it answers, so a
 * row is never shown without its identity.
 * @@@journal-fed — a list the account log keeps current (store/contacts: its events; `toldBy: 'log'`: a skipped stretch)
 * is `fresh: Infinity`, as the devices model: one more surface showing it reads nothing.
 */
export type ContactRelation = Pick<ContactUser, 'id' | 'alias' | 'project_path'>

const relationOf = ({ id, alias, project_path }: ContactUser): ContactRelation => ({ id, alias, project_path })

/** The people these rows name, each of whom must be there (a row of one who is not cannot be drawn). */
async function readRequiredPeople(owner: string, ids: readonly string[]): Promise<void> {
  const sent = askPeople()
  await (await openedImRepository(owner)).putIdentities(await readRequiredDisplayIdentities(ids), sent)
}

/** Friends and own agents: the relation columns; the identity columns live in the IM library. */
export const contactRelations = replica({
  name: 'contactRelations',
  scope: 'account',
  fresh: Infinity,
  toldBy: 'log',
  read: async (owner: string): Promise<ContactRelation[]> => {
    const sent = askPeople()
    const data = await contactsService.getContacts(owner)
    await (await openedImRepository(owner)).putIdentities(data, sent)
    return data.map(relationOf)
  },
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

/**
 * The account's contact labels (groups of contacts, ≠ group chats). Journal-fed: each change arrives with its value
 * (friendship_changed, change 'contact_group'; `placeContactGroup`), so it is read only on mount and on a skipped stretch.
 */
export const contactGroups = replica({
  name: 'contactGroups',
  scope: 'account',
  fresh: Infinity,
  toldBy: 'log',
  read: (owner: string): Promise<ContactGroup[]> => contactsService.getContactGroups(owner),
})

type ContactRequests = { received: FriendRequest[]; sent: FriendRequest[]; invitations: GroupInvitation[] }

/** Friend requests both ways and group invitations: the 「新的请求」 inbox but for join requests. */
export const contactRequests = replica({
  name: 'contactRequests',
  scope: 'account',
  fresh: Infinity,
  toldBy: 'log',
  read: async (owner: string): Promise<ContactRequests> => {
    const [received, sent, invitations] = await Promise.all([
      contactsService.getReceivedRequests(owner),
      contactsService.getSentRequests(owner),
      listGroupInvitations(),
    ])
    const ids = [...new Set([...received, ...sent].flatMap((request) => [request.sender_id, request.receiver_id]))]
    await readRequiredPeople(owner, ids)
    return { received, sent, invitations }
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
    return found
  },
})

/**
 * One group's value from the account log into the list: replaced where it stands, gone on null, or placed after the last
 * group of its sort order (the read orders by sort order, then creation: a new group is the newest).
 */
export function placeContactGroup(current: readonly ContactGroup[], groupId: string, group: ContactGroup | null): ContactGroup[] {
  const at = current.findIndex((each) => each.id === groupId)
  if (group === null) return at < 0 ? [...current] : current.filter((each) => each.id !== groupId)
  if (at >= 0 && current[at]!.sort_order === group.sort_order) return current.map((each, index) => (index === at ? group : each))
  const rest = current.filter((each) => each.id !== groupId)
  const after = rest.findIndex((each) => each.sort_order > group.sort_order)
  return after < 0 ? [...rest, group] : [...rest.slice(0, after), group, ...rest.slice(after)]
}

/**
 * Read again for an event that must be consumed: rejects when the read fails, so the account revision coordinator keeps
 * the event and retries it (a plain `refresh` resolves either way).
 */
export async function refreshStrictly<A extends unknown[], V>(model: Replica<A, V>, ...args: A): Promise<void> {
  await model.refresh(...args)
  const reading = model.peek(...args)
  if (reading.state === 'error') throw reading.error
  if (reading.state === 'value' && reading.error) throw reading.error
}

/** Whether an owned agent answers the people it cannot reply to (its detail page's switch). */
export const agentFailureAutoReply = replica({
  name: 'agentFailureAutoReply',
  scope: 'account',
  read: (_owner: string, agentUserId: string): Promise<boolean> => contactsService.readAgentFailureAutoReply(agentUserId),
})
