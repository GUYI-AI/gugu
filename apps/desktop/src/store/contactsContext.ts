import type { RequestItem } from '../lib/requests/requestItems'
import { createContext, useContext } from 'react'
import { createSelectStore, useSelect, type SelectStore } from '../lib/selectStore'
import type { ContactGroup, ContactGroupChat, ContactUser, FriendRequest } from '@gugu/core/shared/types/contacts'

// #2118 — 每个列表的加载态真值:空态 CTA 只能在成功的权威快照为空时出现;idle/loading 不能闪假空,
// error 必须 fail-loud(不能把基础设施失败伪装成「没有对象」)。
export type ContactsLoadStatus = 'idle' | 'loading' | 'ready' | 'error'

/** A list of requests whose last read failed: why, and reading it again. */
export interface RequestFailure {
  source: string
  error: Error
  retry: () => Promise<void>
}

export interface ContactsContextValue {
  contacts: ContactUser[]
  groups: ContactGroup[]
  groupChats: ContactGroupChat[]
  /** 「新的请求」: every request from every source, as one kind of item (lib/requests/requestItems). */
  requests: readonly RequestItem[]
  /** The lists of requests whose last read failed, each with its own retry. */
  requestFailures: readonly RequestFailure[]
  pendingRequestCount: number
  /** Friend requests and group invitations, and until it is first read the edition's list: the page's skeleton and empty state. */
  requestsStatus: ContactsLoadStatus
  sentRequests: FriendRequest[]
  loadingContacts: boolean
  loadingGroups: boolean
  // #2118 — contacts / groupChats 各自的三态(注意 loadingGroups 是联系人标签 groups,≠ 群聊 groupChats)。
  contactsStatus: ContactsLoadStatus
  groupChatsStatus: ContactsLoadStatus
  sendRequest: (targetUserId: string, message?: string | null) => Promise<void>
  refreshContacts: () => Promise<void>
  refreshGroups: () => Promise<void>
  refreshRequests: () => Promise<void>
  createGroup: (name: string) => Promise<string | null>
  renameGroup: (groupId: string, name: string) => Promise<void>
  deleteGroup: (groupId: string) => Promise<void>
  updateContactAlias: (contactId: string, alias: string) => Promise<void>
  setAgentPublic: (agentId: string, agentPublic: boolean) => Promise<void>
  setAgentDesiredStatus: (agentId: string, desiredStatus: 'online' | 'offline') => Promise<void>
  updateAgentProfile: (agentId: string, fields: { name?: string; bio?: string; avatar?: string | null }) => Promise<void>
  uploadAgentAvatar: (agentId: string, file: File, profile?: { name?: string; bio?: string }) => Promise<void>
  /** 存这只 agent 的形象(颜色 + 休息表情):写进它的头像字段,换掉之前的形象或照片。 */
  removeOwnedAgent: (agentId: string, options?: { removeSocialIdentity?: boolean }) => Promise<void>
  removeContact: (contactId: string) => Promise<void>
}

const EMPTY_CONTACTS: ContactsContextValue = {
  contacts: [],
  groups: [],
  groupChats: [],
  requests: [],
  requestFailures: [],
  pendingRequestCount: 0,
  requestsStatus: 'idle',
  sentRequests: [],
  loadingContacts: false,
  loadingGroups: false,
  contactsStatus: 'idle',
  groupChatsStatus: 'idle',
  sendRequest: async () => {},
  refreshContacts: async () => {},
  refreshGroups: async () => {},
  refreshRequests: async () => {},
  createGroup: async () => null,
  renameGroup: async () => {},
  deleteGroup: async () => {},
  updateContactAlias: async () => {},
  setAgentPublic: async () => {},
  setAgentDesiredStatus: async () => {},
  updateAgentProfile: async () => {},
  uploadAgentAvatar: async () => {},
  removeOwnedAgent: async () => {},
  removeContact: async () => {},
}
export const ContactsContext = createContext<ContactsContextValue>(EMPTY_CONTACTS)

export function useContactsStore(): ContactsContextValue {
  return useContext(ContactsContext)
}

/** 通讯录的读取句柄(@@@select-store):只订阅一格;外壳不随通讯录的每次更新整棵重渲。 */
export const ContactsHandleContext = createContext<SelectStore<ContactsContextValue>>(createSelectStore(EMPTY_CONTACTS))

const NO_CONTACTS: ContactsContextValue['contacts'] = []

/** 只订阅通讯录名单;enabled 为假时不读名单(桌面壳也调手机壳的 hook,那时名单用不上,❌ 跟着每次通讯录更新整棵重渲)。 */
export function useContactList(enabled = true): ContactsContextValue['contacts'] {
  return useSelect(useContext(ContactsHandleContext), (value) => (enabled ? value.contacts : NO_CONTACTS), Object.is)
}

export function usePendingRequestCount(): number {
  return useSelect(useContext(ContactsHandleContext), (value) => value.pendingRequestCount)
}
