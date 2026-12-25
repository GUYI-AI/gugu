import { hiddenSenders } from '@/lib/hiddenSenders'
import { contactAliases } from '../../lib/contactsReplicas'
import type { PromptLinkResolver, DraftLinkName } from '@gugu/session-ui/react/components'
import { idPrefixMatches, uuidPrefixRange } from '@gugu/core/shared/idPrefix'
import { parseShortRef } from '@gugu/core/shared/ui/guguLink'
import type { ChatItem, MessageItem } from '@gugu/core/shared/types/chat'
import { i18n } from '../../i18n'
import { chatFileMetadata } from '../../lib/fileMetadataReplica'
import { messageById } from '../../lib/messageById'
import { messagesByIdPrefix } from '../../lib/messageIdPrefix'
import { readableTopic } from '../../lib/readableTopic'
import { replicaAccount } from '../../lib/replica'
import type { ChatContextValue } from '../../store/chatContext'
import { directoryDevices, directoryRows, liveDeviceSessions, unreadDevices } from '../../session/renderer/lib/remote-sessions/session-directory'
import { linkedFileReading } from '../markdown/linkedFileReading'
import { linkPillMessageName, linkPillMessageSender } from '../markdown/linkPillMessageName'

type ReadChatStore = () => Pick<ChatContextValue, 'chats' | 'identitiesById'>
type LinkTarget = Parameters<PromptLinkResolver>[0]['target']
type LinkMark = NonNullable<DraftLinkName['mark']>

const linkKind = (target: LinkTarget) => target.kind === 'msg' || (target.kind === 'chat' && target.messageId) ? 'message' : target.kind

export const unavailableName = (target: LinkTarget): DraftLinkName =>
  ({ name: i18n.t('messaging:linkPill.' + linkKind(target) + 'Unavailable'), mark: null, title: i18n.t('messaging:linkPill.unavailable') })

function chatName(chat: ChatItem | null, getStore: ReadChatStore): DraftLinkName | null {
  if (!chat || chat.status !== 'active') return null
  const peer = chat.peer_user_id ? getStore().identitiesById[chat.peer_user_id] : undefined
  const mark = chat.kind === 'group' || chat.kind === 'topic' ? chat.kind : peer?.type === 'agent' ? 'agent' : 'person'
  return { name: mark === 'group' || mark === 'topic' ? chat.name : chat.peer_alias?.trim() || (peer?.display_name ?? chat.name), mark }
}

function messageName(row: MessageItem | null, chatId: string, getStore: ReadChatStore): string | null {
  if (!row || row.chat_id !== chatId || row.retracted_at || hiddenSenders().has(row.sender_user_id ?? '')) return null
  const identities = getStore().identitiesById
  return linkPillMessageName(row, i18n.getFixedT(null, 'messaging'), linkPillMessageSender(identities[row.sender_user_id ?? ''], contactAliases.peekValue()?.[row.sender_user_id ?? '']))
}

function sessionName(sessionId: string, href: string): string | null | undefined {
  const devices = directoryDevices(), live = liveDeviceSessions()
  const rows = directoryRows(devices, live)
  const matches = parseShortRef(href)
    ? idPrefixMatches(sessionId, rows, (row) => row.session.conversationId).map(([, row]) => row)
    : rows.filter(({ session }) => session.conversationId === sessionId)
  if (matches.length === 1) return matches[0]!.session.title
  return matches.length > 1 || !devices.length || unreadDevices(devices, live).length ? undefined : null
}

const joinedChat = (getStore: ReadChatStore, chatId: string) => getStore().chats.find(row => row.id === chatId)
// Rendering a row must never start a read. Undefined is unknown; null is a known unavailable target.
function cachedName(getStore: ReadChatStore, { target, href }: Parameters<PromptLinkResolver>[0]): string | null | undefined {
  if (target.kind === 'session') return sessionName(target.sessionId, href)
  if (target.kind === 'file') {
    const file = chatFileMetadata.peekValue(target.itemId)
    return file === undefined || file?.status === 'pending' ? undefined : linkedFileReading(file, false).name
  }
  if (target.kind !== 'chat') return undefined
  if (target.messageId) {
    const row = messageById.peekValue(target.messageId)
    return row === undefined ? undefined : messageName(row, target.chatId, getStore)
  }
  const chat = joinedChat(getStore, target.chatId) ?? readableTopic.peekValue(target.chatId)
  return chat !== undefined ? chatName(chat, getStore)?.name ?? null : undefined
}
const kindLabel = { chat: 'group.settings.groupFallback', message: 'linkPill.previewMessage', file: 'composer.file', session: 'chatArea.peek.session' }

export const isLinkNameReader = (account: string | undefined) => account && replicaAccount().id === account && replicaAccount().live
export function previewLinkName(account: string | undefined, getStore: ReadChatStore, link: Parameters<PromptLinkResolver>[0]): string {
  const name = isLinkNameReader(account) ? cachedName(getStore, link) : undefined
  return name === null ? unavailableName(link.target).name : name?.trim() ? name : i18n.t('messaging:' + kindLabel[linkKind(link.target)])
}

export async function readName(account: string, getStore: ReadChatStore, { href, target }: Parameters<PromptLinkResolver>[0], messageChat?: string): Promise<DraftLinkName | null> {
  const named = (name: string | null, mark: LinkMark) => name?.trim() ? { name, mark } : unavailableName(target)
  switch (target.kind) {
    case 'file': {
      const { name, reason } = linkedFileReading(await chatFileMetadata.fetch(target.itemId), false)
      return named(reason ? null : name, 'file')
    }
    case 'chat': {
      if (target.messageId) return named(messageName(await messageById.fetch(target.messageId), target.chatId, getStore), 'message')
      return chatName(joinedChat(getStore, target.chatId) ?? await readableTopic.fetch(target.chatId), getStore) ?? unavailableName(target)
    }
    case 'msg': {
      if (!messageChat) return null
      if (!uuidPrefixRange(target.prefix)) return named(messageName(await messageById.fetch(target.prefix), messageChat, getStore), 'message')
      const rows = await messagesByIdPrefix(messageChat, target.prefix, account)
      return rows.length > 1 ? null : named(messageName(rows[0] ?? null, messageChat, getStore), 'message')
    }
    case 'session': {
      const name = sessionName(target.sessionId, href)
      if (name === undefined) return null
      return name === null ? unavailableName(target) : { name, mark: 'session' }
    }
  }
}
