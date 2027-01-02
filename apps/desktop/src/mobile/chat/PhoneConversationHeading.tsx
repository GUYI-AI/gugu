import { edition } from '@gugu/edition/renderer'
import { IdentityDetail } from '@/components/IdentityDetail'
import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { CapsuleHalo } from '@renderer/features/tabs/tab-bar/capsule-halo'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { Avatar } from '@/components/Avatar'
import { Button } from '@/components/ui/Button'
import { Hash } from '@/lib/icons'
import { cn } from '@/lib/cn'
import { ScrollableChatTitle } from './ScrollableChatTitle'
import './phone-conversation.css'

type Identity = {
  chat: ChatItem
  avatar: string | null
  isAgent: boolean
  sourceName: string | null
  source?: ChatItem
}

type HeadingProps = {
  name: string
  topic?: boolean
  centered?: boolean
  label: string
  onOpen: () => void
  identity?: Identity
}

export function PhoneConversationHeading({ name, topic = false, centered = false, label, onOpen, identity }: HeadingProps) {
  if (identity) return <ConversationChip key={identity.chat.id} identity={identity} name={name} label={label} onOpen={onOpen} />
  return <Button
    variant="ghost"
    className={cn('gg-phone-conversation-heading window-no-drag-region flex-1 !min-h-0 !min-w-0 !w-full !p-0 !text-[var(--fg)] !text-[length:var(--font-title)] !font-semibold', centered ? '!justify-center' : '!justify-start')}
    aria-label={label}
    onClick={onOpen}
  >
    {topic && !/^[#＃]/.test(name.trimStart()) ? <Hash className="size-4 shrink-0" aria-hidden /> : null}
    <span className="truncate">{name}</span>
  </Button>
}

function ConversationChip({ name, label, identity, onOpen }: HeadingProps & { identity: Identity }) {
  const { chat, isAgent, avatar, sourceName, source } = identity
  const compact = edition.account.useManaged() && edition.shell.chrome?.compactHeading
  const topic = chat.kind === 'topic'
  const title = <ScrollableChatTitle name={name} />
  const owner = source ?? chat
  const portrait = (size: number) => <Avatar name={sourceName || name} size={size} avatarUrl={avatar}
    seed={owner.peer_user_id ?? owner.id} isAgent={isAgent}
    variant={owner.kind === 'group' ? 'group' : 'default'} />
  if (topic) return <ButtonPrimitive type="button" onClick={onOpen} aria-label={label} aria-description={name} data-phone-topic-title="" data-phone-header-capsule="" className="gg-phone-topic-title">
    <span className="gg-phone-topic-head-name">
      {title}
    </span>
    <CapsuleHalo />
  </ButtonPrimitive>
  const chip = 'gg-phone-conversation-heading gg-room-chip window-no-drag-region'
  const heading = <>
    {!isAgent && portrait(24)}
    <span className={compact ? 'flex min-w-0 items-center text-start' : 'min-w-0 text-start'}>{title}
      <IdentityDetail id={chat.peer_user_id} placement="heading" phone /></span>
  </>
  return <ButtonPrimitive type="button" onClick={onOpen} aria-label={label} aria-description={name} data-phone-header-capsule="" className={chip}>
    {heading}
    <CapsuleHalo />
  </ButtonPrimitive>
}
