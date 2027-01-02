import { Capacitor, registerPlugin } from '@capacitor/core'
import type { HostCatalog } from '../../shared/host-localization'
import type { CardListed, ChatNotificationPresentation, NotificationTap } from './types'
import { pluginSubscription } from './pluginSubscription'

// #3416 Android shows an account's new messages as one card through our native presenter (GuguChatNotificationsPlugin.java):
// one conversation is drawn as that conversation (the other person's or the group's face, the real author per message),
// several as a list with the total. The renderer has already resolved names and faces from the identity directory —
// nothing here, or in a push payload, looks anyone up.
const native = registerPlugin<{
  plain(options: { accountId: string; title: string; body: string; channelId: string }): Promise<{ displayed: boolean }>
  waitOwner(options: { accountId: string; scope: string; active: boolean }): Promise<void>
  waits(options: { accountId: string; scope: string; lines: string[]; alert: boolean; channelId: string }): Promise<void>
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

export const showPlainCard = async (accountId: string, title: string, body: string, channelId: string) =>
  ({ success: true, ...await native.plain({ accountId, title, body, channelId }) })

export function bindWaitOwner(accountId: string, signal: AbortSignal) {
  const scope = crypto.randomUUID()
  const ready = native.waitOwner({ accountId, scope, active: true }).then(() => true, () => false)
  signal.addEventListener('abort', () => {
    void native.waitOwner({ accountId, scope, active: false }).catch(() => undefined)
  }, { once: true })
  return async (lines: string[], alert: boolean, channelId: string) => {
    if (await ready && !signal.aborted) await native.waits({ accountId, scope, lines, alert, channelId })
  }
}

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
  return pluginSubscription((live) => native.addListener('opened', (data) => {
    if (!live()) return
    if (data.inbox === true) return listener({ chatId: null, inbox: true })
    const { chatId, messageId } = data
    if (typeof chatId !== 'string' || chatId.length === 0) return
    listener({ chatId, ...(typeof messageId === 'string' && messageId.length > 0 ? { messageId } : {}) })
  }))
}
