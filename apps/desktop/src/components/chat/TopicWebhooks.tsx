import type { ChatItem, GroupChatSettings } from '@gugu/core/shared/types/chat'
import type { WebhookMember } from '../../lib/groups/groupWebhooks'
import { WebhookPages } from './GroupWebhookPages'
import { settingsBodyStyle, settingsMobileBodyStyle } from './groupSettingsStyles'
import { SettingsPageFrame, SettingsPageHead } from './groupSettingsUi'
import type { WebhooksPage } from './useSettingsPages'
import { WebhookEntry } from './WebhookEntry'

// A group topic's webhooks, in its details. The pages and their reads are the group's; what differs is who gets them (the
// source group's owner and admins) and whom a webhook can point at (the topic's members).

/** Nothing for anyone else, nor on a topic of a private or AI chat, which takes no webhooks. */
export function TopicWebhookEntry({ chatId, source, settings, onOpen, phone }: {
  chatId: string
  /** The chat the topic grew out of. */
  source: ChatItem | undefined
  /** The topic's, as the viewer reads them; null until read. */
  settings: GroupChatSettings | null
  onOpen: () => void
  phone: boolean
}) {
  if (source?.kind !== 'group' || !settings?.can_manage) return null
  return <WebhookEntry chatId={chatId} onOpen={onOpen} phone={phone} testId="topic-settings-webhooks" />
}

export function TopicWebhookPages({ chatId, members, page, push, pop, onClose }: {
  chatId: string
  members: readonly WebhookMember[]
  page: WebhooksPage
  push: (page: WebhooksPage) => void
  pop: () => void
  /** The phone's details page closes itself; the desktop's tab has its own ×. */
  onClose: (() => void) | undefined
}) {
  const phone = onClose !== undefined
  return (
    <SettingsPageFrame page={page}>
      <WebhookPages chatId={chatId} members={members} page={page} push={push} pop={pop}
        head={(title, action) => <SettingsPageHead title={title} action={action} onBack={pop} onClose={onClose} mobile={phone} />}
        bodyStyle={phone ? settingsMobileBodyStyle : settingsBodyStyle} />
    </SettingsPageFrame>
  )
}
