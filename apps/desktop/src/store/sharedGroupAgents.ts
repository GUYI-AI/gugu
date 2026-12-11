import { useMemo } from 'react'
import type { ContactUser } from '@gugu/core/shared/types/contacts'
import { sharedGroupAgentsOf } from '../lib/contactGroupChats'
import type { ContactRelation } from '../lib/contactsReplicas'
import type { Identity, Profile } from '../lib/displayIdentity'
import { useRosters } from '../lib/rosterChanges'
import { useAuth } from './auth'
import { useChatStore } from './chatContext'
import { useContactsStore } from './contactsContext'

// 投影逐行沿用:这一行的内容(身份各格 + 关系四格)与上一次投影出的那个对象一样,就还是那个对象 —— 重拉整张通讯录时
// 每个身份都会被重新 put 成新对象,按引用沿用不住。行组件(memo)凭引用知道「我这一行没变」:改一个 agent 的名字只重画那一行,❌ 整列。
const lastProjected = new Map<string, ContactUser>()
/** A contact is its two cells and the relation. A profile not held yet leaves its fields absent: not read, ❌ null. */
export function projectContact(identity: Identity, profile: Profile | undefined, relation: ContactRelation): ContactUser {
  const next: ContactUser = { ...profile, ...identity, ...relation }
  const previous = lastProjected.get(next.id)
  if (previous && sameFields(previous, next)) return previous
  lastProjected.set(next.id, next)
  return next
}
function sameFields(a: ContactUser, b: ContactUser): boolean {
  const keys = Object.keys(b) as (keyof ContactUser)[]
  return keys.length === Object.keys(a).length && keys.every((key) => Object.is(a[key], b[key]))
}

const NO_GROUPS: readonly string[] = []

/** Other people's agents in my groups (neither mine nor my contacts), from the rosters of all my groups, read while `shown`. */
export function useSharedGroupAgents(shown: boolean): ContactUser[] {
  const { groupChats } = useContactsStore()
  const { identitiesById, profilesById } = useChatStore('identitiesById', 'profilesById')
  const userId = useAuth().user?.id ?? null
  const rosterIds = useRosters(useMemo(() => (shown ? groupChats.map((group) => group.id) : NO_GROUPS), [shown, groupChats]))
  return useMemo(() => sharedGroupAgentsOf(groupChats, rosterIds, identitiesById, userId)
    .map((identity) => projectContact(identity, profilesById[identity.id], { id: identity.id })), [groupChats, rosterIds, identitiesById, profilesById, userId])
}
