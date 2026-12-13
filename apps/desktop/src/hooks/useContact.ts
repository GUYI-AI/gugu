import { useMemo } from 'react'
import type { ContactUser } from '@gugu/core/shared/types/contacts'
import { contactAliases, friendIds, personProfile } from '@/lib/contactsReplicas'
import type { Identity, Profile } from '@/lib/displayIdentity'
import { useReplica, type Reading } from '@/lib/replica'
import { useAuth } from '@/store/auth'
import { useChatStoreSelect } from '@/store/chatContext'
import { contactOf } from '@/store/sharedGroupAgents'

/** An agent of mine in use: ❌ one removed, or one whose profile says its task was archived. */
export function isMyAgentInUse(identity: Identity | undefined, profile: Profile | undefined, owner: string | null | undefined): boolean {
  return !!owner && identity?.type === 'agent' && identity.owner_user_id === owner && !identity.removed_at && !profile?.session_archived_at
}

/** An agent of mine from its cells, read by its id when one is missing; `reading` says how that went. */
export function useMyAgent(id: string | null | undefined): { agent: ContactUser | undefined; reading: Reading<true> } {
  const owner = useAuth().user?.id ?? null
  const identity = useChatStoreSelect((store) => (id ? store.identitiesById[id] : undefined))
  const profile = useChatStoreSelect((store) => (id ? store.profilesById[id] : undefined))
  const maybeMine = !identity || (identity.type === 'agent' && identity.owner_user_id === owner)
  const reading = useReplica(personProfile, id && maybeMine && !(identity && profile) ? [id] : null)
  const agent = useMemo(() => (profile && isMyAgentInUse(identity, profile, owner) ? contactOf(identity!, profile, undefined, owner) : undefined), [identity, profile, owner])
  return { agent, reading }
}

/** One contact of mine, a friend or an agent in use, by the name I gave them; undefined = not one, or not known yet. ❌ The whole list for one person. */
export function useContact(id: string | null | undefined): ContactUser | undefined {
  const owner = useAuth().user?.id ?? null
  const { agent } = useMyAgent(id)
  const identity = useChatStoreSelect((store) => (id ? store.identitiesById[id] : undefined))
  const profile = useChatStoreSelect((store) => (id ? store.profilesById[id] : undefined))
  const human = identity?.type === 'human' && identity.id !== owner ? identity : undefined
  const asked = useReplica(friendIds, human ? [] : null)
  const friend = human && asked.state === 'value' && asked.value.includes(human.id) ? human : undefined
  const named = useReplica(contactAliases, agent || friend ? [] : null)
  const aliases = named.state === 'value' ? named.value : undefined
  const known = agent ?? friend
  const alias = known && aliases ? aliases[known.id] ?? null : undefined
  return useMemo(() => (agent || friend ? contactOf(identity!, profile, alias, owner) : undefined), [agent, friend, identity, profile, alias, owner])
}
