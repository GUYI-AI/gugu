import { hasProfile, type ContactGroupChat, type ContactUser } from '@gugu/core/shared/types/contacts'
import { groupContacts } from '@/lib/contactsListSort'
import { contactAgents, peopleContacts } from '@/components/contacts/contactSelectors'

/** 朋友只列加过的人,与桌面通讯录同一个 people-only selector;群里的 Agent 另列。按读音排。 */
export function partnerFriends(contacts: readonly ContactUser[]): ContactUser[] {
  const byId = new Map(peopleContacts(contacts).map(contact => [contact.id, contact]))
  return groupContacts([...byId.values()]).flatMap((section) => section.items)
}

/** 群里遇到的 Agent:同桌面 Agent 库的数据来源,只列别人的 Agent,按读音排。 */
export function partnerGroupAgents(contacts: readonly ContactUser[], sharedGroupAgents: readonly ContactUser[], myId: string): ContactUser[] {
  return groupContacts(contactAgents(contacts, sharedGroupAgents).filter(agent => agent.owner_user_id && agent.owner_user_id !== myId))
    .flatMap(section => section.items)
}

type DeviceBucket = { key: string; label: string; agents: ContactUser[]; rooms: ContactGroupChat[] }

/** Use stable device IDs. Two computers can share a label. A room belongs under its first owned agent only. */
export function partnerDeviceGroups(
  agents: readonly ContactUser[],
  rooms: readonly ContactGroupChat[],
  rosters: Readonly<Record<string, readonly string[]>>,
  machines: ReadonlyMap<string, string>,
  other: string,
) {
  const buckets = new Map<string, DeviceBucket>()
  const devices = new Map<string, DeviceBucket>()
  for (const agent of agents) {
    const id = hasProfile(agent) && agent.device_id && machines.has(agent.device_id) ? agent.device_id : ''
    const bucket: DeviceBucket = buckets.get(id) ?? { key: id, label: machines.get(id) ?? other, agents: [], rooms: [] }
    bucket.agents.push(agent)
    buckets.set(id, bucket)
    devices.set(agent.id, bucket)
  }
  const rest: ContactGroupChat[] = []
  for (const room of rooms) {
    const owner = rosters[room.id]?.find(id => devices.has(id))
    const bucket = owner ? devices.get(owner) : null
    if (bucket) bucket.rooms.push(room)
    else rest.push(room)
  }
  const grouped = [...machines.keys(), ''].flatMap(key => buckets.get(key) ?? [])
  return { grouped, rest }
}
