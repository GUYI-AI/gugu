import { createDraftWriter } from '@/store/chatDraftWrites'
import type { ChatContextValue } from '@/store/chatContext'
import { ChatContext } from '@/store/chatStoreContext'
import type { ContactsContextValue } from '@/store/contactsContext'
import { ContactsContext, ContactsHandleContext } from '@/store/contactsStoreContexts'

// A component rendered on its own has no React root to have given it the chat or contacts store: in tests it reads empty
// ones unless the test provides its own. The product has no such default (the hooks throw). Set as signed-out-auth.ts
// does, and for its reasons only context modules and type-only imports are loaded here: nothing tests mock.

const EMPTY_CHAT_STORE: ChatContextValue = {
  conversations: { read: () => { throw new Error('ChatProvider conversation is unavailable') },
    subscribe: () => () => undefined, setFollowingTail: () => undefined, actions: () => EMPTY_CHAT_STORE, errorOf: () => null },
  getImRepository: async () => { throw new Error('ChatProvider repository is unavailable') },
  subscribeAccountRevision: () => () => undefined,
  identitiesById: {},
  identitiesRead: false,
  profilesById: {},
  chats: [],
  activeChatId: null,
  activeChat: null,
  messages: [],
  loadingChats: false,
  chatsLoadFailed: false,
  chatsRead: false,
  loadingMessages: false, messageWindowReady: false,
  messagesError: null,
  hasMoreOlder: false,
  loadingOlder: false,
  loadNewerMessages: async () => {},
  loadMessageAnchor: async () => {},
  markMessageVisible: () => {},
  returnToLatestMessages: async () => {},
  memberReadSeqs: {},
  memberJoinSeqs: {},
  drafts: {},
  draftMentions: {},
  draftAttachments: {},
  draftQuotes: {},
  setDraftQuote: () => {},
  draftWhispers: {},
  setDraftWhisper: () => {},
  takeDraftAudience: () => ({}),
  returnDraftAudience: () => true,
  openUnreadChat: async () => {},
  jumpToUnreadEntry: async () => {},
  setActiveChatId: () => {},
  sendMessage: async () => undefined,
  forwardMessage: async () => { throw new Error('Chat store is not ready') },
  createTopic: async () => { throw new Error('Chat store is not ready') },
  sendAttachmentsToChat: async () => undefined,
  sendAttachments: async () => undefined,
  sendMessageToChat: async () => undefined,
  retrySend: () => {},
  discardSend: () => {},
  toggleReaction: async () => {},
  refreshChats: async () => {},
  readChatRows: async () => [],
  refreshMessages: async () => {},
  loadOlderMessages: async () => {},
  setFollowingTail: () => {},
  createGroupChat: async () => '',
  removeMessage: () => {},
  deleteMessage: async () => {},
  appendMessage: () => {},
  upsertChat: () => {},
  pinChat: async () => {},
  deleteChat: async () => {},
  hideConversation: () => {},
  leaveGroup: async () => {},
  setChatNotificationLevel: async () => {},
  setAlias: () => {},
  markRead: async () => {},
  setDraft: () => {},
  keepDraft: () => {},
  setDraftMentions: () => {},
  setDraftAttachments: () => {},
}

const EMPTY_CONTACTS: ContactsContextValue = {
  contacts: [],
  groupChats: [],
  requests: [],
  requestFailures: [],
  pendingRequestCount: 0,
  requestsStatus: 'idle',
  sentRequests: [],
  loadingContacts: false,
  contactsStatus: 'idle',
  groupChatsStatus: 'idle',
  sendRequest: async () => {},
  refreshContacts: async () => {},
  refreshRequests: async () => {},
  updateContactAlias: async () => {},
  setAgentDesiredStatus: async () => {},
  updateAgentProfile: async () => {},
  uploadAgentAvatar: async () => {},
  removeOwnedAgent: async () => {},
  removeContact: async () => {},
}
// The value never changes, so nothing is ever told.
const still = <T>(value: T) => ({ get: () => value, subscribe: () => () => {}, publish: () => {}, notify: () => {}, set: () => {} })
const writer = createDraftWriter(() => EMPTY_CHAT_STORE)

Object.assign(ChatContext, { _currentValue: { store: still({ ...EMPTY_CHAT_STORE, ...writer }), writer } })
Object.assign(ContactsContext, { _currentValue: EMPTY_CONTACTS })
Object.assign(ContactsHandleContext, { _currentValue: still(EMPTY_CONTACTS) })
