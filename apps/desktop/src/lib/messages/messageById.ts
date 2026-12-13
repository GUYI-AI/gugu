import type { MessageItem } from '@gugu/core/shared/types/chat'
import { chatService } from '../chat'
import { replica, replicaAccount } from '../replica'
import { subscribeMessageGone } from '../messageGone'

/** One message by id, read as the person reading (RLS): `null` when they cannot read it. A retraction: surfaces call `refresh(id)`. */
export const messageById = replica({
  name: 'messageById',
  scope: 'account',
  keep: 5 * 60_000,
  networkRead: ({ signal }, accountId: string, messageId: string): Promise<MessageItem | null> => chatService.getMessageById(messageId, accountId, signal),
})

subscribeMessageGone((_chatId, _seq, local) => {
  if (local && replicaAccount().id === local.accountId) messageById.set([local.messageId], null)
})
