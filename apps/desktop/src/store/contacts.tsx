import { useContactVisibility } from '@/lib/messages/conversationPeer'
import { useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef } from 'react'
import type { GroupInvitation } from '../lib/groupInvitations'
import { rendererLogger } from '../lib/log'
import { contactsService } from '../lib/contacts'
import { contactGroupChatsOf } from '../lib/contactGroupChats'
import { contactOf, projectContact } from './sharedGroupAgents'
import { contactAliases, contactGroups, contactRequests, friendIds, friends, groupJoinRequests, placeContactGroup, refreshStrictly } from '../lib/contactsReplicas'
import { ownedAgents, placeOwnedAgents, tell } from '../lib/ownedAgents'
import { useReplica, useReplicaFetching, type Reading } from '../lib/replica'
import { useAuth } from './auth'
import { useChatStore, useStoreValueBy } from './chatContext'
import { UI_EVENTS } from '../lib/uiEvents'
import { ContactsContext, ContactsHandleContext, type ContactsContextValue, type ContactsLoadStatus } from './contactsContext'
import { createSelectStore } from '../lib/selectStore'
import type { ContactGroup, ContactUser, FriendRequest } from '@gugu/core/shared/types/contacts'
import { readPeopleInto } from '../lib/account/readPeopleInto'
import { managedGroupChats, type ManagedGroupJoinRequest } from '../lib/groupJoinRequests'
import { friendRequestEntries } from '../lib/requestHistory'
import { recordContactsRender } from '../lib/perfCounters'
import { readAliasChange, readContactGroupChange, type AccountRevisionOperation } from '../lib/account/accountEvents'
import { renameOwnedAgent } from '../lib/archiveOwnedAgent'
import { i18n } from '../i18n'
import { useTranslation } from 'react-i18next'
import { requestItems, requestNotifications, type RequestItem, type RequestSource } from '../lib/requests/requestItems'
import { edition } from '@gugu/edition/renderer'
import { setRequestNotifications } from '../lib/notification-center'

const NO_CONTACTS: ContactUser[] = []
const NO_GROUPS: ContactGroup[] = []
const NO_REQUESTS: FriendRequest[] = []
const NO_INVITATIONS: GroupInvitation[] = []
const NO_JOIN_REQUESTS: ManagedGroupJoinRequest[] = []
const NO_REQUEST_ITEMS: RequestItem[] = []
const HELD = { read: false }

/** Several readings a surface draws as one: an error while one failed, loading until each has answered. */
function statusOf(readings: readonly Reading<unknown>[]): ContactsLoadStatus {
  if (readings.some((reading) => reading.state === 'error' || (reading.state === 'value' && reading.error))) return 'error'
  return readings.some((reading) => reading.state === 'unknown') ? 'loading' : 'ready'
}
/** A reading whose last read failed. */
function failureOf(reading: Reading<unknown>): Error | null {
  return (reading.state === 'unknown' ? null : reading.error) ?? null
}

export function ContactsProvider({ children, active = true }: { children: React.ReactNode; active?: boolean }) {
  const { user: authenticatedUser } = useAuth()
  const visibleContact = useContactVisibility()
  const userId = active ? authenticatedUser?.id ?? null : null
  const { t: requestCopy } = useTranslation('contacts')
  const { identitiesById, profilesById, getImRepository, subscribeAccountRevision, setAlias, loadingChats, chatsLoadFailed, chatsRead } = useChatStore('identitiesById', 'profilesById', 'getImRepository', 'subscribeAccountRevision', 'setAlias', 'loadingChats', 'chatsLoadFailed', 'chatsRead')
  // The lists are replicas (lib/contactsReplicas.ts): a reading each; the account boundary is theirs.
  // @@@contacts-read-on-show - read here: what waits for an answer, which the badge counts. The rest is what is held: a
  // surface that lists the contacts reads them (`useReadContacts`), and they stay for the run.
  const friendsReading = useReplica(friends, userId ? [] : null, HELD)
  const ownedReading = useReplica(ownedAgents, userId ? [] : null, HELD)
  const aliasesReading = useReplica(contactAliases, userId ? [] : null, HELD)
  const groupsReading = useReplica(contactGroups, userId ? [] : null, HELD)
  const requestsReading = useReplica(contactRequests, userId ? [] : null)
  // 「我在哪些群」只有一份:会话投影(chat store 的 chats)。从前这里另拉一张整表(探针 + 全部成员 + 分块 chats + 共享 agent),
  // 每来一条消息、每次已读都重拉一遍。
  // 每来一条消息 chats 就换一份,而群这几项(名字、成员、角色、免打扰)多半没变:只订阅这几项(@@@select-store),
  // 通讯录(常驻、藏着时也挂着)不跟着每条消息重渲。
  const groupChats = useStoreValueBy((store) => contactGroupChatsOf(store.chats), (store) => contactGroupChatsOf(store.chats))
  // @@@6418 我管理的群收到的入群申请 —— 与好友申请同归「新的请求」。管理的群集合变了(新建群、被设为管理员、群解散)才重读;
  // 同一组群的其它字段变化不触发。错误单独记,❌ 连累好友申请那一路。
  const managedGroupKey = managedGroupChats(groupChats).map((group) => group.id).sort().join(',')
  // An account that manages no group has nobody to ask about.
  const joinRequestsReading = useReplica(groupJoinRequests, userId && managedGroupKey ? [managedGroupKey] : null)
  // The revision listeners below read the managed groups of the moment they run, ❌ resubscribe when they change.
  const managedGroupKeyRef = useRef(managedGroupKey)
  managedGroupKeyRef.current = managedGroupKey
  const loadingFriends = useReplicaFetching(friends, [])
  const loadingOwned = useReplicaFetching(ownedAgents, [])
  const loadingAliases = useReplicaFetching(contactAliases, [])
  const loadingContacts = loadingFriends || loadingOwned || loadingAliases
  const loadingGroups = useReplicaFetching(contactGroups, [])
  // #2118 — contacts / groupChats 各自的加载三态(见 ContactsLoadStatus)。空态 CTA 只在 ready 且为空时出现;一次刷新失败 = error,
  // 旧列表照常画(空列表 + error 显失败与重试,❌ 冒充「没有联系人」)。
  const contactsStatus: ContactsLoadStatus = !userId ? 'idle' : statusOf([friendsReading, ownedReading, aliasesReading])
  // #2118 投影读失败 = error(旧行照常画,空着不冒充「没有群」);冷启还没有一行 = loading。
  const groupChatsStatus: ContactsLoadStatus = !userId ? 'idle' : chatsLoadFailed ? 'error' : loadingChats && groupChats.length === 0 ? 'loading' : 'ready'
  const editionRequests = edition.requests.useRequests()
  const requestsRead: ContactsLoadStatus = !userId ? 'idle' : statusOf([requestsReading])
  const requestsStatus: ContactsLoadStatus = requestsRead === 'ready' && editionRequests.status === 'loading' ? 'loading' : requestsRead
  const friendRows = friendsReading.state === 'value' ? friendsReading.value : null,
    ownedRows = ownedReading.state === 'value' ? ownedReading.value : null,
    aliases = aliasesReading.state === 'value' ? aliasesReading.value : null,
    groups = groupsReading.state === 'value' ? groupsReading.value : NO_GROUPS,
    pendingRequests = requestsReading.state === 'value' ? requestsReading.value.pending : NO_REQUESTS,
    answeredRequests = requestsReading.state === 'value' ? requestsReading.value.decided : NO_REQUESTS,
    groupInvitations = requestsReading.state === 'value' ? requestsReading.value.invitations : NO_INVITATIONS,
    managedJoinRequests = joinRequestsReading.state === 'value' ? joinRequestsReading.value : NO_JOIN_REQUESTS

  const loadFriends = useCallback(async () => { await Promise.all([friendIds.refresh(), friends.refresh()]) }, [])
  const loadContacts = useCallback(async () => { await Promise.all([loadFriends(), ownedAgents.refresh(), contactAliases.refresh()]) }, [loadFriends])
  const loadGroups = useCallback(() => contactGroups.refresh(), [])
  const loadRequests = useCallback(() => contactRequests.refresh(), [])
  const loadGroupJoinRequests = useCallback(() => groupJoinRequests.refresh(), [])
  const refreshEditionRequests = editionRequests.refresh
  const refreshAllRequests = useCallback(async () => {
    await Promise.all([loadRequests(), loadGroupJoinRequests(), refreshEditionRequests()])
  }, [loadGroupJoinRequests, loadRequests, refreshEditionRequests])

  /** One person's row, read now. */
  const readPerson = useCallback(async (id: string) => readPeopleInto(await getImRepository(), [id]), [getImRepository])

  // ── Durable account revision consumers ─────────────────────────────────────
  useEffect(() => {
    if (!userId) return

    // A consumed revision rejects when its read fails (refreshStrictly): the coordinator keeps the event and retries it.
    // @@@chat-projection I7 — 会话列表只有一个属主(chat store 的投影):本域只刷**自己拥有**的那几个面。
    // @@@contacts-one-consumer — the contacts domain is one consumer of its four events: a batch
    // reads each list it needs once, however many events name it, where a surface shows it. Events that carry their value
    // (an alias, a contact group) write the cell and read nothing; `agent_changed` names one agent, which is read by its id
    // with the people of the chat list (lib/sync/accountList, `names`).
    // 入群申请也走这一条(gugu-backend 给群主、管理员和发起人发 friend_requests_changed):同一个「新的请求」收件箱。
    type Read = 'friends' | 'requests'
    const readOnce = (reads: ReadonlySet<Read>) => Promise.all([...reads].flatMap((read) => read === 'friends'
      ? [refreshStrictly(friendIds), refreshStrictly(friends)]
      : [refreshStrictly(contactRequests), refreshStrictly(groupJoinRequests, managedGroupKeyRef.current)])).then(() => undefined)
    const handleChanges = (operations: readonly AccountRevisionOperation[]) => {
      const reads = new Set<Read>()
      const aliases = new Map<string, string | null>()
      const groups: Array<{ groupId: string; group: ContactGroup | null }> = []
      for (const { event, payload } of operations) {
        if (event === 'friend_requests_changed' || event === 'group_invitations_changed') { reads.add('requests'); continue }
        // A removal leaves its rooms by their roster events (@@@roster-delta); the identity cell is written from the event.
        if (event === 'agent_changed') continue
        const group = readContactGroupChange(payload)
        if (group) { groups.push(group); continue }
        const alias = readAliasChange(payload)
        const contactId = (payload as { contact_user_id?: unknown } | null)?.contact_user_id
        if (alias && typeof contactId === 'string') { aliases.set(contactId, alias.alias); continue }
        // Any other friendship change: a friend added or gone (the request that led to it has its own event).
        reads.add('friends')
      }
      if (groups.length) tell(contactGroups, (held) => groups.reduce((list, { groupId, group }) => placeContactGroup(list, groupId, group), held))
      if (aliases.size) tell(contactAliases, (held) => ({ ...held, ...Object.fromEntries(aliases) }))
      return readOnce(reads)
    }
    // #6091 会话页「重命名 Agent」改名落在主进程 / 宿主(不经过这里的 updateAgentProfile),本地还存着旧的 display_name ——
    // 收到广播就按 id 重读这一个,❌ 挂着旧名等 realtime 兜底。
    const handleOwnedAgentRenamed = (event: Event) => { void readPerson((event as CustomEvent<{ agentUserId: string }>).detail.agentUserId) }
    window.addEventListener(UI_EVENTS.ownedAgentRenamed, handleOwnedAgentRenamed)
    const unsubscribes = [
      subscribeAccountRevision(['friend_requests_changed', 'group_invitations_changed', 'friendship_changed', 'agent_changed'], handleChanges),
    ]

    return () => {
      window.removeEventListener(UI_EVENTS.ownedAgentRenamed, handleOwnedAgentRenamed)
      for (const unsubscribe of unsubscribes) unsubscribe()
    }
  }, [userId, subscribeAccountRevision, readPerson])

  // ── Actions ────────────────────────────────────────────────────────────────
  const sendRequest = useCallback(
    async (targetUserId: string, message?: string | null) => {
      if (!userId) return
      await contactsService.sendRequest(userId, targetUserId, message)
      await loadRequests()
    },
    [userId, loadRequests],
  )

  const acceptRequest = useCallback(
    async (requestId: string) => {
      const result = await contactsService.acceptRequest(requestId)
      await Promise.all([
        loadFriends(),
        loadRequests(),
      ])
      return result
    },
    [loadFriends, loadRequests],
  )

  const rejectRequest = useCallback(
    async (requestId: string) => {
      await contactsService.rejectRequest(requestId)
      await loadRequests()
    },
    [loadRequests],
  )

  const createGroup = useCallback(
    async (name: string) => {
      if (!userId) return null
      const entry = contactGroups.at()
      const group = await contactsService.createContactGroup(userId, name)
      entry.set((current) => current && [...current, group])
      return group.id
    },
    [userId],
  )

  const renameGroup = useCallback(async (groupId: string, name: string) => {
    const entry = contactGroups.at()
    await contactsService.renameContactGroup(groupId, name)
    entry.set((current) => current?.map((group) => (group.id === groupId ? { ...group, name: name.trim() } : group)))
  }, [])

  const deleteGroup = useCallback(async (groupId: string) => {
    const entry = contactGroups.at()
    await contactsService.deleteContactGroup(groupId)
    entry.set((current) => current?.filter((group) => group.id !== groupId))
  }, [])

  const updateContactAlias = useCallback(
    async (contactId: string, alias: string) => {
      if (!userId) return
      const nextAlias = alias.trim() || null
      const entry = contactAliases.at()
      await contactsService.updateContactAlias(userId, contactId, alias)
      entry.set((current) => current && { ...current, [contactId]: nextAlias })
      setAlias({ personId: contactId }, nextAlias)
    },
    [userId, setAlias],
  )

  const setAgentPublic = useCallback(async (agentId: string, agentPublic: boolean) => {
    const updated = await contactsService.setAgentPublic(agentId, agentPublic)
    await (await getImRepository()).putIdentities([updated])
  }, [getImRepository])

  const setAgentDesiredStatus = useCallback(async (agentId: string, desiredStatus: 'online' | 'offline') => {
    const updated = await contactsService.setAgentDesiredStatus(agentId, desiredStatus)
    await (await getImRepository()).putIdentities([updated])
  }, [getImRepository])

  const applyAgentProfileUpdate = useCallback(async (updated: ContactUser) => (await getImRepository()).putIdentities([updated]), [getImRepository])

  // #1228: update an owned agent's name + bio together (真接 bio — was dropped before).
  // The name is the agent's task name. A task on this device is renamed on its host (renameOwnedAgent, the same rename the
  // tab and the sidebar make), which publishes it and tells the agent; a task elsewhere (maybe off) or none is renamed on
  // the identity here, and the device running the task adopts it. Bio and avatar are the identity's own.
  const updateAgentProfile = useCallback(async (agentId: string, fields: { name?: string; bio?: string; avatar?: string | null }) => {
    const name = fields.name?.trim()
    if (fields.name !== undefined && !name) throw new Error(i18n.t('errors.nameRequired', { ns: 'contacts' }))
    const renamedOn = name !== undefined ? await renameOwnedAgent(agentId, name) : null
    const renamedOnHost = renamedOn !== null
    const identityFields = {
      ...(name !== undefined && !renamedOnHost ? { display_name: name } : {}),
      ...(fields.bio !== undefined ? { bio: fields.bio } : {}),
      ...(fields.avatar !== undefined ? { avatar: fields.avatar } : {}),
    }
    const updated = Object.keys(identityFields).length > 0 ? await contactsService.updateOwnedAgentProfile(agentId, identityFields) : null
    if (updated) await applyAgentProfileUpdate(updated)
    else await readPerson(agentId)
  }, [applyAgentProfileUpdate, readPerson])

  const uploadAgentAvatar = useCallback(async (agentId: string, file: File, profile?: { name?: string; bio?: string }) => {
    // The name (if any) goes the one rename way (updateAgentProfile → renameOwnedAgent); the upload carries the rest.
    if (profile?.name !== undefined) await updateAgentProfile(agentId, { name: profile.name })
    const updated = await contactsService.uploadOwnedAgentAvatar(agentId, file, {
      ...(profile?.bio !== undefined ? { bio: profile.bio } : {}),
    })
    await applyAgentProfileUpdate(updated)
  }, [applyAgentProfileUpdate, updateAgentProfile])

  /** 删掉一个好友:云端确认后,本地先拿掉它(落在发起删除的那个账号,❌ 换号后的下一个),再按权威数据重读。 */
  const removeContact = useCallback(
    async (contactId: string) => {
      const held = [friendIds.at(), friends.at()]
      const groups = contactGroups.at()
      await contactsService.removeContact(contactId)
      for (const entry of held) entry.set((current) => current?.filter((id) => id !== contactId))
      groups.set((current) => current?.map((group) => ({
        ...group,
        contactIds: group.contactIds.filter((id) => id !== contactId),
      })))
      await Promise.all([
        loadFriends(),
        loadGroups(),
        loadRequests(),
      ])
    },
    [loadFriends, loadGroups, loadRequests],
  )

  const removeOwnedAgent = useCallback(
    async (agentId: string, options?: { removeSocialIdentity?: boolean }) => {
      // The archive reports its authoritative receipt before views reload. A failed re-read
      // cannot turn a confirmed archive into a failure.
      await contactsService.removeOwnedAgent(agentId, options)
      try {
        const rows = await readPerson(agentId)
        if (userId) placeOwnedAgents(userId, [agentId], rows)
        await refreshStrictly(contactGroups)
      } catch (error) {
        rendererLogger('contacts/archive').error({ error, agentId }, 'Archived agent; refreshing contacts failed')
      }
    },
    [readPerson, userId],
  )

  // @@@request-items - every list of requests, as one (lib/requests/requestItems): the page, the badge, the bell and the
  // bell's buttons read these.
  const requests = useMemo(() => {
    if (!userId) return NO_REQUEST_ITEMS
    const withPeers = (rows: FriendRequest[]) => rows.map((request) => ({ ...request, sender: identitiesById[request.sender_id], receiver: identitiesById[request.receiver_id] }))
    const mine = (request: FriendRequest) => request.sender_id === userId
    const all = [...pendingRequests, ...answeredRequests]
    return requestItems(
      {
        friendRequests: friendRequestEntries(withPeers(all.filter((request) => !mine(request))), withPeers(all.filter(mine))),
        groupInvitations,
        groupJoinRequests: managedJoinRequests,
        editionRequests: editionRequests.rows,
      },
      {
        t: requestCopy,
        identity: (id) => identitiesById[id],
        aliases,
        groupAliases: new Map(groupChats.map((group) => [group.id, group.alias])),
        acceptRequest, rejectRequest, refreshRequests: refreshAllRequests, refreshGroupJoinRequests: loadGroupJoinRequests,
      },
    )
  }, [userId, pendingRequests, answeredRequests, groupInvitations, managedJoinRequests, editionRequests.rows, identitiesById, aliases, groupChats, requestCopy, acceptRequest, rejectRequest, refreshAllRequests, loadGroupJoinRequests])
  const friendRequestsFailure = failureOf(requestsReading), joinRequestsFailure = failureOf(joinRequestsReading)
  const requestFailures = useMemo(() => [
    { source: 'friend-request', error: friendRequestsFailure, retry: refreshAllRequests },
    { source: 'group-join-request', error: joinRequestsFailure, retry: loadGroupJoinRequests },
    { source: 'edition-request', error: editionRequests.error, retry: refreshEditionRequests },
  ].flatMap(({ error, ...failure }) => (error ? [{ ...failure, error }] : [])), [friendRequestsFailure, joinRequestsFailure, editionRequests.error, refreshAllRequests, loadGroupJoinRequests, refreshEditionRequests])

  // The bell lists what 「新的请求」 holds for me to decide (lib/notification-center.ts): the outcomes of those answered
  // too. A list that is unknown or failed shows none of its own there and keeps its read marks. An account that manages
  // no group has no join requests; until the group list has been read, which groups it manages is unknown.
  useEffect(() => {
    if (!userId) return
    const valid = (reading: Reading<unknown>) => reading.state === 'value' && !reading.error
    const unread: RequestSource[] = [
      ...(valid(requestsReading) ? [] : ['friend-request', 'group-invitation'] as const),
      ...(chatsRead && (!managedGroupKey || valid(joinRequestsReading)) ? [] : ['group-join-request'] as const),
      ...(editionRequests.status === 'ready' ? [] : ['edition-request'] as const),
    ]
    setRequestNotifications(userId, requestNotifications(requests.filter((item) => !unread.includes(item.source))), unread)
  }, [userId, requestsReading, joinRequestsReading, chatsRead, managedGroupKey, editionRequests.status, requests])

  // 值只在它自己的输入变了时才换:从前每次渲染新建一份(连同按身份投影的几百个联系人),每个读通讯录的组件跟着重渲染。
  const value = useMemo(() => {
    recordContactsRender()
    const requireIdentity = (id: string) => { const identity = identitiesById[id]; if (!identity) throw new Error(`Missing committed identity ${id}`); return identity }
    const withPeers = (rows: FriendRequest[]) => rows.map((request) => ({ ...request, sender: identitiesById[request.sender_id], receiver: identitiesById[request.receiver_id] }))
    // My own agent may be among the friends of a legacy row: once.
    const contacts = friendRows && ownedRows && aliases ? [...new Set([...friendRows, ...ownedRows])].filter(visibleContact).map((id) => projectContact(contactOf(requireIdentity(id), profilesById[id], aliases[id] ?? null, userId))) : NO_CONTACTS
    const sentRequests = pendingRequests.filter((request) => request.sender_id === userId)
    return {
      contacts,
      groups,
      groupChats,
      requests,
      requestFailures,
      pendingRequestCount: requests.filter((item) => item.pending).length,
      requestsStatus,
      sentRequests: withPeers(sentRequests),
      loadingContacts,
      loadingGroups,
      contactsStatus,
      groupChatsStatus,
      sendRequest,
      refreshContacts: loadContacts,
      refreshGroups: loadGroups,
      refreshRequests: refreshAllRequests,
      createGroup,
      renameGroup,
      deleteGroup,
      updateContactAlias,
      setAgentPublic,
      setAgentDesiredStatus,
      updateAgentProfile,
      uploadAgentAvatar,
      removeOwnedAgent,
      removeContact,
    }
  }, [
    userId, visibleContact, friendRows, ownedRows, aliases, identitiesById, profilesById, groups, groupChats, pendingRequests,
    requests, requestFailures, requestsStatus, loadingContacts,
    loadingGroups, contactsStatus, groupChatsStatus, sendRequest,
    loadContacts, loadGroups, refreshAllRequests, createGroup, renameGroup,
    deleteGroup, updateContactAlias, setAgentPublic, setAgentDesiredStatus,
    updateAgentProfile, uploadAgentAvatar, removeOwnedAgent, removeContact,
  ])
  const [store] = useState(() => createSelectStore<ContactsContextValue>(value))
  store.publish(value)
  useLayoutEffect(() => { store.notify() }, [store, value])
  return <ContactsHandleContext.Provider value={store}><ContactsContext.Provider value={value}>{children}</ContactsContext.Provider></ContactsHandleContext.Provider>
}
