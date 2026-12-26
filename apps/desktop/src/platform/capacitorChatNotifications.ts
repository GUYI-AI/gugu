import { Capacitor, registerPlugin } from '@capacitor/core'
import type { HostCatalog } from '../../shared/host-localization'
import type { CardListed, ChatNotificationPresentation, NotificationTap } from './types'

// #3416 Android shows an account's new messages as one card through our native presenter (GuguChatNotificationsPlugin.java):
// one conversation is drawn as that conversation (the other person's or the group's face, the real author per message),
// several as a list with the total. The renderer has already resolved names and faces from the identity directory —
// nothing here, or in a push payload, looks anyone up.
const native = registerPlugin<{
  show(options: {
    channelId: string
    body: string
    silent: boolean
    accountId: string
    messageId?: string
    noticeId?: string
    sentAt: number
    update: boolean
    conversation: ChatNotificationPresentation['conversation']
    author: ChatNotificationPresentation['author']
    labels: HostCatalog['chatCard']
  }): Promise<{ displayed: boolean }>
  read(options: { accountId: string; chatIds: string[]; nothingUnread: boolean }): Promise<void>
  listed(options: { accountId: string; channelId: string; conversations: CardListed[]; labels: HostCatalog['chatCard'] }): Promise<void>
  addListener(event: 'opened', listener: (data: Record<string, unknown>) => void): Promise<{ remove: () => Promise<void> }>
}>('GuguChatNotifications')

export const conversationNotificationsAvailable = () =>
  Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('GuguChatNotifications')

export async function showConversationNotification(
  payload: { body?: string; silent?: boolean },
  presentation: ChatNotificationPresentation,
  channelId: string,
  labels: HostCatalog['chatCard'],
): Promise<{ success: true; displayed: boolean }> {
  const { displayed } = await native.show({
    channelId,
    body: payload.body ?? '',
    silent: payload.silent === true,
    accountId: presentation.accountId,
    ...(presentation.noticeId ? { noticeId: presentation.noticeId } : { messageId: presentation.messageId }),
    sentAt: presentation.sentAt,
    update: presentation.update === true,
    conversation: presentation.conversation,
    author: presentation.author,
    labels,
  })
  return { success: true, displayed }
}

/** Conversations read to their end: they leave the message card's count (the card goes when nothing is left, or when
 * nothing of mine is unread). */
export function readConversationNotifications(accountId: string, chatIds: string[], nothingUnread: boolean): Promise<void> {
  return native.read({ accountId, chatIds, nothingUnread })
}

/** A cold start's conversations new since the app last ran, oldest first: they take over the push service's card. */
export function listConversationNotifications(accountId: string, conversations: CardListed[], channelId: string, labels: HostCatalog['chatCard']): Promise<void> {
  return native.listed({ accountId, channelId, conversations, labels })
}

/** A tap on the message card: the conversation and message the closed card shows (a cold-start tap is kept by the plugin
 * until the first listener). */
export function subscribeConversationNotificationTaps(listener: (tap: NotificationTap) => void): () => void {
  if (!conversationNotificationsAvailable()) return () => undefined
  let active = true
  let handle: { remove: () => Promise<void> } | null = null
  void native.addListener('opened', (data) => {
    if (!active) return
    const { chatId, messageId } = data
    if (typeof chatId !== 'string' || chatId.length === 0) return
    listener({ chatId, ...(typeof messageId === 'string' && messageId.length > 0 ? { messageId } : {}) })
  }).then(
    (registered) => {
      handle = registered
      if (!active) void registered.remove().catch(() => undefined)
    },
    () => undefined,
  )
  return () => {
    if (!active) return
    active = false
    if (handle) void handle.remove().catch(() => undefined)
  }
}
