import { useCallback, type ReactNode } from 'react'
import { PromptLinkResolverContext, type PromptLinkResolver } from '@gugu/session-ui/react/components'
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
import { directoryDevices, directoryRows, liveDeviceSessions } from '../../session/renderer/lib/remote-sessions/session-directory'
import { linkedFileReading } from '../markdown/linkedFileReading'
import { linkPillMessageName, linkPillMessageSender } from '../markdown/linkPillMessageName'

type ReadChatStore = ReturnType<typeof useChatStoreReader>

function chatName(chat: ChatItem | null, getStore: ReadChatStore): string | null {
  if (!chat || chat.status !== 'active') return null
  const peer = chat.peer_user_id ? getStore().identitiesById[chat.peer_user_id] : undefined
  return chat.kind === 'group' || chat.kind === 'topic' ? chat.name : peer?.display_name ?? chat.name
}

function messageName(row: MessageItem | null, chatId: string, getStore: ReadChatStore): string | null {
  if (!row || row.chat_id !== chatId || row.retracted_at) return null
  const identities = getStore().identitiesById
  return linkPillMessageName(row, (key, words) => i18n.t('messaging:' + key, words), linkPillMessageSender(identities[row.sender_user_id ?? '']))
}

function sessionName(sessionId: string, href: string): string | null {
  const rows = directoryRows(directoryDevices(), liveDeviceSessions())
  const matches = parseShortRef(href)
    ? idPrefixMatches(sessionId, rows, (row) => row.session.conversationId).map(([, row]) => row)
    : rows.filter(({ session }) => session.conversationId === sessionId)
  return matches.length === 1 ? matches[0]!.session.title : null
}

async function readName(account: string, getStore: ReadChatStore, { href, target }: Parameters<PromptLinkResolver>[0], messageChat?: string): Promise<string | null> {
  switch (target.kind) {
    case 'file': {
      const { name, reason } = linkedFileReading(await chatFileMetadata.fetch(target.itemId), false)
      return reason ? null : name
    }
    case 'chat': {
      if (target.messageId) return messageName(await messageById.fetch(target.messageId), target.chatId, getStore)
      const joined = getStore().chats.find(row => row.id === target.chatId)
      return chatName(joined ?? await readableTopic.fetch(target.chatId), getStore)
    }
    case 'msg': {
      if (!messageChat) return null
      if (!uuidPrefixRange(target.prefix)) return messageName(await messageById.fetch(target.prefix), messageChat, getStore)
      const rows = await messagesByIdPrefix(messageChat, target.prefix, account)
      return rows.length === 1 ? messageName(rows[0]!, messageChat, getStore) : null
    }
    case 'session': return sessionName(target.sessionId, href)
  }
}

/** Editable links may ask for names, never follow a target or apply a user mention. */
export function ComposerLinkNames({ account, children }: { account: string; children: ReactNode }) {
  const getStore = useChatStoreReader()
  const resolve = useCallback<PromptLinkResolver>(async (link, chat) => {
    if (replicaAccount().id !== account || !replicaAccount().live) return null
    const name = await readName(account, getStore, link, chat)
    return replicaAccount().id === account && replicaAccount().live && name?.trim() ? name : null
  }, [account, getStore])
  return <PromptLinkResolverContext.Provider value={resolve}>{children}</PromptLinkResolverContext.Provider>
}
