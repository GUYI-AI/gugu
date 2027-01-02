import { shownAs } from '../lib/contactDisplayName'
import { Avatar } from './Avatar'
import { useShownAgentName } from '@/hooks/useShownAgentName'
import { useAvatarIdentity } from '@/lib/avatarIdentity'
import type { AutomationTestId } from '../lib/automationDom'
import type { MemberProfileCardModel } from './MemberProfileCard'
import type { ActiveMemberProfile, MemberProfileHandle } from './memberProfileModels'
import { Popover } from './ui/Popover'
import { useTranslation } from 'react-i18next'
import { useAuth } from '../store/auth'
import { openMessageSender } from '../lib/openMessageSender'
import { canOpenPrivateChat, useOpenable } from '../lib/people/privateChat'
import { useMessageSenderTarget } from './chat/MessageSenderContext'
import { useMobileShell } from '../hooks/useMobileShell'

/**
 * An avatar that opens its member's profile card: the card's Trigger (a second press closes it). Beside the card on the
 * desktop its open state is lit, to say whose card it is; the phone's card is a bottom sheet over the page, tied to no
 * avatar, so nothing there is lit.
 */
export function MemberProfileAvatarButton({
  member,
  testId,
  avatarSize = 'sm',
  buttonSize = 34,
  isAgent = member.type === 'agent',
  messageSenderId,
  profile,
}: {
  member: MemberProfileCardModel
  testId: AutomationTestId
  avatarSize?: 'sm' | 'md'
  buttonSize?: number
  isAgent?: boolean
  messageSenderId?: string
  profile: { handle: MemberProfileHandle; payload: ActiveMemberProfile }
}) {
  const { t } = useTranslation('contacts')
  const identity = useAvatarIdentity(isAgent ? member.id : '')
  const name = useShownAgentName({ name: member.displayName, createdAt: isAgent ? identity?.created_at ?? undefined : undefined })
  // A message's avatar, Ctrl/Cmd-clicked: the sender's 1:1 opens beside (as a row's does) when there is one of mine
  // (@@@open-to-me); otherwise its card opens, as on a plain click.
  const sender = useMessageSenderTarget()
  const { user } = useAuth()
  const openable = useOpenable(sender?.kind === 'sender' && isAgent ? sender.userId : '')
  const beside = sender?.kind === 'sender' && canOpenPrivateChat({ id: sender.userId, type: member.type, openable }, user?.id) ? sender : null
  const phone = useMobileShell()
  return (
    <Popover.Trigger
      handle={profile.handle}
      payload={profile.payload}
      className={phone ? 'gg-pressable border border-transparent bg-transparent'
        : 'gg-pressable border border-transparent bg-transparent data-[popup-open]:border-[var(--primary)] data-[popup-open]:bg-[var(--accent-tint-row)]'}
      data-testid={testId}
      data-group-member-id={member.id}
      data-group-member-type={member.type}
      data-group-member-role={member.role}
      data-message-sender-id={messageSenderId}
      data-profile-member-id={member.id}
      data-profile-member-type={member.type}
      data-profile-member-role={member.role}
      aria-label={t('profile.viewProfile', { name: shownAs(name, member.alias) })}
      // 只开这张卡,❌ 再冒泡成点了这一行 / 这条消息。
      onClick={(event) => {
        event.stopPropagation()
        if (beside && (event.metaKey || event.ctrlKey)) { event.preventBaseUIHandler(); openMessageSender(beside, true) }
      }}
      style={{
        width: buttonSize,
        height: buttonSize,
        borderRadius: avatarSize === 'md' ? 7 : 8,
        color: 'inherit',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 0,
        cursor: 'pointer',
        flexShrink: 0,
        // 手机长按头像是 App 自己的手势(群消息里 = @ 他),❌ 弹系统的图片菜单(存储到相册 / 拷贝)。
        WebkitTouchCallout: 'none',
      }}
    >
      <Avatar
        name={name}
        avatarUrl={member.avatar}
        seed={member.id}
        size={avatarSize}
        isAgent={isAgent}
        agentStatus={member.agentStatus}
      />
    </Popover.Trigger>
  )
}
