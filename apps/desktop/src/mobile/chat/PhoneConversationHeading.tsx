import { edition } from '@gugu/edition/renderer'
import { IdentityDetail } from '@/components/IdentityDetail'
import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CapsuleHalo } from '@renderer/features/tabs/tab-bar/capsule-halo'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { Avatar } from '@/components/Avatar'
import { ChatManagementActions } from '@/components/chat/ChatManagementActions'
import { Button } from '@/components/ui/Button'
import { Popover } from '@/components/ui/Popover'
import { useBackLayer } from '@/components/ui/sheetStack'
import { ChevronDown, ChevronRight, Hash, Info } from '@/lib/icons'
import { cn } from '@/lib/cn'
import { useChatStore } from '@/store/chatContext'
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
  const { t } = useTranslation('messaging')
  const { pinChat, setChatNotificationLevel } = useChatStore('pinChat', 'setChatNotificationLevel')
  const [open, setOpen] = useState(false)
  useBackLayer(() => setOpen(false), open)
  const compact = edition.account.useManaged() && edition.shell.chrome?.compactHeading
  const topic = chat.kind === 'topic'
  const title = topic && !/^[#＃]/.test(name.trimStart()) ? '# ' + name : name
  const owner = source ?? chat
  const portrait = (size: number) => <Avatar name={sourceName || name} size={size} avatarUrl={avatar}
    seed={owner.peer_user_id ?? owner.id} isAgent={isAgent}
    variant={owner.kind === 'group' ? 'group' : 'default'} />
  if (topic) return <ButtonPrimitive type="button" onClick={onOpen} aria-label={label} data-phone-topic-title="" data-phone-header-capsule="" className="gg-phone-topic-title">
    <span className="gg-phone-topic-head-name">
      {title !== name && <Hash aria-hidden />}
      <span className="truncate">{name}</span>
    </span>
    <CapsuleHalo />
  </ButtonPrimitive>
  const chip = 'gg-phone-conversation-heading gg-room-chip window-no-drag-region'
  const heading = <>
    {!isAgent && portrait(24)}
    <span className={compact ? 'flex min-w-0 items-center text-start' : 'min-w-0 text-start'}><span className="block truncate">{title}</span>
      <IdentityDetail id={chat.peer_user_id} placement="heading" phone /></span>
  </>
  if (chat.kind === 'group' || isAgent) return <ButtonPrimitive type="button" onClick={onOpen} aria-label={label} data-phone-header-capsule="" className={chip}>
    {heading}
    <CapsuleHalo />
  </ButtonPrimitive>
  return <Popover.Root open={open} onOpenChange={setOpen}>
    <Popover.Trigger aria-label={label} data-phone-header-capsule="" className={chip}>
      {heading}
      {!compact && <ChevronDown size={16} aria-hidden className="shrink-0" />}
      <CapsuleHalo />
    </Popover.Trigger>
    {open && <Popover.Portal>
      <Popover.Positioner align="center" sideOffset={8} collisionPadding={12}>
        <Popover.Popup aria-label={label} className="gg-room-card">
          <div className="flex items-center gap-3">
            {portrait(52)}
            <div className="min-w-0">
              <strong className="block truncate">{title}</strong>
              <IdentityDetail id={chat.peer_user_id} placement="card" name={name} agent={isAgent} phone />
              {sourceName && <span className="block truncate text-xs text-[var(--muted-fg)]">{sourceName}</span>}
            </div>
          </div>
          <ChatManagementActions activeChat={chat} appearance="card"
            onSetNotificationLevel={level => setChatNotificationLevel(chat.id, level)}
            onTogglePinned={pinned => pinChat(chat.id, pinned)} />
          <ButtonPrimitive type="button" data-testid="phone-conversation-details" className="flex w-full items-center gap-3 py-3"
            onClick={() => { setOpen(false); onOpen() }}>
            <Info size={20} />{t('conversationCard.details')}<ChevronRight size={16} className="ms-auto" />
          </ButtonPrimitive>
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>}
  </Popover.Root>
}
