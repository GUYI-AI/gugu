import { useCallback, type ReactNode } from 'react'
import { PromptLinkResolverContext, type PromptLinkResolver, type DraftLinkName } from '@gugu/session-ui/react/components'
import { idPrefixMatches, uuidPrefixRange } from '@gugu/core/shared/idPrefix'
import { parseShortRef } from '@gugu/core/shared/ui/guguLink'
import type { ChatItem, MessageItem } from '@gugu/core/shared/types/chat'
import { i18n } from '../../i18n'
import { chatFileMetadata } from '../../lib/fileMetadataReplica'
import { messageById } from '../../lib/messageById'
import { messagesByIdPrefix } from '../../lib/messageIdPrefix'
import { readableTopic } from '../../lib/readableTopic'
import { replicaAccount } from '../../lib/replica'
import { useChatStoreReader } from '../../store/chatContext'
import { directoryDevices, directoryRows, liveDeviceSessions, unreadDevices } from '../../session/renderer/lib/remote-sessions/session-directory'
import { linkedFileReading } from '../markdown/linkedFileReading'
import { linkPillMessageName, linkPillMessageSender } from '../markdown/linkPillMessageName'

type ReadChatStore = ReturnType<typeof useChatStoreReader>
type LinkTarget = Parameters<PromptLinkResolver>[0]['target']
type LinkMark = NonNullable<DraftLinkName['mark']>

function unavailableName(target: LinkTarget): DraftLinkName {
  const kind = target.kind === 'msg' || (target.kind === 'chat' && target.messageId) ? 'message' : target.kind
  return { name: i18n.t('messaging:linkPill.' + kind + 'Unavailable'), mark: null, title: i18n.t('messaging:linkPill.unavailable') }
}

function chatName(chat: ChatItem | null, getStore: ReadChatStore): DraftLinkName | null {
  if (!chat || chat.status !== 'active') return null
  const peer = chat.peer_user_id ? getStore().identitiesById[chat.peer_user_id] : undefined
  const mark = chat.kind === 'group' || chat.kind === 'topic' ? chat.kind : peer?.type === 'agent' ? 'agent' : 'person'
  return { name: mark === 'group' || mark === 'topic' ? chat.name : peer?.display_name ?? chat.name, mark }
}

function messageName(row: MessageItem | null, chatId: string, getStore: ReadChatStore): string | null {
  if (!row || row.chat_id !== chatId || row.retracted_at) return null
  const identities = getStore().identitiesById
  return linkPillMessageName(row, (key, words) => i18n.t('messaging:' + key, words), linkPillMessageSender(identities[row.sender_user_id ?? '']))
}

function sessionName(sessionId: string, href: string): DraftLinkName | null | undefined {
  const devices = directoryDevices(), live = liveDeviceSessions()
  const rows = directoryRows(devices, live)
  const matches = parseShortRef(href)
    ? idPrefixMatches(sessionId, rows, (row) => row.session.conversationId).map(([, row]) => row)
    : rows.filter(({ session }) => session.conversationId === sessionId)
  if (matches.length === 1) return { name: matches[0]!.session.title, mark: 'session' }
  return matches.length > 1 || !devices.length || unreadDevices(devices, live).length ? undefined : null
}

async function readName(account: string, getStore: ReadChatStore, { href, target }: Parameters<PromptLinkResolver>[0], messageChat?: string): Promise<DraftLinkName | null> {
  const named = (name: string | null, mark: LinkMark) => name?.trim() ? { name, mark } : unavailableName(target)
  switch (target.kind) {
    case 'file': {
      const { name, reason } = linkedFileReading(await chatFileMetadata.fetch(target.itemId), false)
      return named(reason ? null : name, 'file')
    }
    case 'chat': {
      if (target.messageId) return named(messageName(await messageById.fetch(target.messageId), target.chatId, getStore), 'message')
      const joined = getStore().chats.find(row => row.id === target.chatId)
      return chatName(joined ?? await readableTopic.fetch(target.chatId), getStore) ?? unavailableName(target)
    }
    case 'msg': {
      if (!messageChat) return null
      if (!uuidPrefixRange(target.prefix)) return named(messageName(await messageById.fetch(target.prefix), messageChat, getStore), 'message')
      const rows = await messagesByIdPrefix(messageChat, target.prefix, account)
      return rows.length > 1 ? null : named(messageName(rows[0] ?? null, messageChat, getStore), 'message')
    }
    case 'session': {
      const name = sessionName(target.sessionId, href)
      return name === undefined ? null : name ?? unavailableName(target)
    }
  }
}

/** Editable links may ask for names, never follow a target or apply a user mention. */
export function ComposerLinkNames({ account, children }: { account: string; children: ReactNode }) {
  const getStore = useChatStoreReader()
  const resolve = useCallback<PromptLinkResolver>(async (link, chat) => {
    if (replicaAccount().id !== account || !replicaAccount().live) return null
    const name = await readName(account, getStore, link, chat).catch(() => unavailableName(link.target))
    return replicaAccount().id === account && replicaAccount().live ? name : null
  }, [account, getStore])
  return <PromptLinkResolverContext.Provider value={resolve}>{children}</PromptLinkResolverContext.Provider>
}
