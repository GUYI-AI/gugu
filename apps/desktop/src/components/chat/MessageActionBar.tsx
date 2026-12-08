import { useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Ellipsis, Reply, Smile } from '@/lib/icons'
import { IconButton } from '../ui/IconButton'
import { DropdownMenu } from '../ui/Menu'
import { MessageStarButton } from './MessageStarButton'
import type { StarMessage } from '@/lib/messages/messageStar'
import { Popover } from '../ui/Popover'

/** A popup opened by one bar button. The button is its Trigger, so pressing it again closes it (Base UI owns open/close). */
interface BarPopup<Content = ReactNode> {
  open: boolean
  onOpenChange: (open: boolean) => void
  content: Content
}

export interface MessageActions {
  /** false while the reply streams in, or once the message is retracted: the slot stays, the buttons do not. */
  live: boolean
  react: BarPopup
  /** `narrow`: only ⋯ is shown, so its menu carries the emoji row and reply too. */
  more: BarPopup<(narrow: boolean) => ReactNode>
  onReply: () => void
}

/**
 * @@@message-actions - The emoji / reply / more buttons live in the message row: right of the bubble for others, left of
 * mine (my read ring sits between the bubble and them). The slot is always reserved (--gg-msg-actions-w, which the message
 * column adds to its width and the bubble's max width leaves out), so showing the buttons never moves the bubble. Hover, keyboard focus or an open menu shows them.
 * They are centred on the bubble and stick to the visible edge of the list when a long bubble is half scrolled out
 * (messageBubbleChrome.css). The inner row anchors the personal star at the bubble corner outside normal flow.
 * `actions` null = no bar in this row (phones use the long-press menu).
 */
export function MessageActionRow({ mine, starMessage, actions, children }: { mine: boolean; starMessage?: StarMessage; actions: MessageActions | null; children: ReactNode }) {
  // Mounted on the first pointer or focus, so a window of hundreds of rows does not hold two menu roots each.
  const [armed, setArmed] = useState(false)
  const arm = () => setArmed(true)
  return (
    <div data-message-actions-row="" data-mine={mine || undefined} data-actions={actions ? '' : undefined}
      data-open={actions && (actions.react.open || actions.more.open) || undefined}
      onPointerEnter={actions ? arm : undefined} onFocus={actions ? arm : undefined}>
      <div data-message-bubble-row="true" style={{ position: 'relative', display: 'flex', flexDirection: 'row', alignItems: 'flex-end', gap: '4px', minWidth: 0 }}>
        {children}
        {starMessage && <MessageStarButton message={starMessage} mine={mine} />}
      </div>
      {actions && <div className="gg-msg-actions-slot">{armed && actions.live && <MessageActionBar {...actions} />}</div>}
    </div>
  )
}

function MessageActionBar({ react, more, onReply }: MessageActions) {
  const { t } = useTranslation('messaging')
  const bar = useRef<HTMLDivElement>(null)
  // A narrow chat (messageBubbleChrome.css) hides 🙂 and ↩; what is on screen decides what ⋯ opens.
  const [narrow, setNarrow] = useState(false)
  const button = (action: 'react' | 'reply' | 'more', title: string, Icon: typeof Smile, onClick?: () => void) => (
    <IconButton size="sm" data-action={action} aria-label={title} title={title} onClick={(event) => { event.stopPropagation(); onClick?.() }}>
      <span className="pointer-events-none flex size-5 items-center justify-center"><Icon size={16} /></span>
    </IconButton>
  )
  return (
    <div ref={bar} className="gg-msg-actions" data-testid="message-hover-actions">
      <Popover.Root open={react.open} onOpenChange={react.onOpenChange} modal={false}>
        <Popover.Trigger render={button('react', t('message.actions.react'), Smile)} />
        {react.content}
      </Popover.Root>
      {button('reply', t('message.actions.reply'), Reply, onReply)}
      <DropdownMenu.Root open={more.open} modal={false} onOpenChange={(open) => {
        const react = bar.current?.querySelector('[data-action="react"]')
        if (open && react) setNarrow(getComputedStyle(react).display === 'none')
        more.onOpenChange(open)
      }}>
        <DropdownMenu.Trigger render={button('more', t('message.actions.more'), Ellipsis)} />
        {more.content(narrow)}
      </DropdownMenu.Root>
    </div>
  )
}
