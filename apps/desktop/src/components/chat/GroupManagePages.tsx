import type { CSSProperties, ReactNode, Ref } from 'react'
import { useTranslation } from 'react-i18next'
import type { GroupChatSettings, UpdateGroupChatSettingsInput } from '@gugu/core/shared/types/chat'
import { GroupSettingsManagePage } from './GroupSettingsManagePage'
import { WebhookPages } from './GroupWebhookPages'
import { useGroupWebhooks } from './useGroupWebhooks'
import type { WebhookMember } from '../../lib/groups/groupWebhooks'
import { isWebhooksPage, type ManagePage } from './useSettingsPages'

/**
 * 群管理和它下面的页(#3934 Webhook 列表、每个 Webhook)。只有群主/管理员进得来;这一页的个数和 Webhook 那两页读的是同一份名单。
 * 从 GroupMembersSection 拆出来:那个文件行数冻结。
 */
export function GroupManagePages({ scrollRef, page, chatId, settings, members, totalMembers, onUpdate, head, bodyStyle, errorLine, push, pop }: {
  scrollRef?: Ref<HTMLDivElement>
  page: ManagePage
  chatId: string
  /** The group's current members, the ones a webhook can point at. */
  members: readonly WebhookMember[]
  settings: GroupChatSettings
  totalMembers: number | null
  onUpdate: (input: UpdateGroupChatSettingsInput) => Promise<boolean>
  head: (title: ReactNode, action?: ReactNode) => ReactNode
  bodyStyle: CSSProperties
  errorLine: ReactNode
  push: (page: ManagePage) => void
  pop: () => void
}) {
  const { t } = useTranslation('messaging')
  const webhooks = useGroupWebhooks(chatId)
  if (isWebhooksPage(page)) return <WebhookPages chatId={chatId} members={members} page={page} scrollRef={scrollRef} head={head} bodyStyle={bodyStyle} push={push} pop={pop} />
  return (
    <>
      {head(t('group.settings.manage'))}
      <div ref={scrollRef} style={bodyStyle}>
        <GroupSettingsManagePage chatId={chatId} settings={settings} totalMembers={totalMembers} onUpdate={onUpdate}
          webhookCount={webhooks.hooks?.length ?? null} onOpenWebhooks={() => push('webhooks')} />
        {errorLine}
      </div>
    </>
  )
}
