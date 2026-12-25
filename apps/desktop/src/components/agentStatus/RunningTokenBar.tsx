// 单聊和群聊共用一行运行条，状态词供读屏，放不下的头像进 +N。
// @@@1696 Owner 11-24 replaced visible “running” text with a glyph; keep the state in accessible labels. Owner 10-30 chose one row, with +N for overflow.
import { useContactAliases } from '../../hooks/useContactAliases'
import { shownAs } from '../../lib/contactDisplayName'
import { useEffect, useRef, useState, type FocusEvent, type ReactNode, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { useShownAgentName } from '@/hooks/useShownAgentName'
import { useAvatarIdentity } from '@/lib/avatarIdentity'
import { CLISpinner } from '@renderer/lib/components/cliSpinner'
import type { MouseEvent } from 'react'
import { Avatar } from '../Avatar'
import { useLongPress } from '../../hooks/useLongPress'
import { useMobileShell } from '../../hooks/useMobileShell'
import { resolveAgentRunningDisplayName } from '../../lib/agentRunningStatusModels'
import type { RunningToken } from '../../lib/runningToken'
import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { Popover } from '../ui/Popover'
import { RowHoverCard } from '../ui/RowHoverCard'
import { RowHoverCardController, useRowHoverCardOpen, useRowHoverCardTrigger } from '../ui/rowHoverCardController'
import { Chip } from '../ui/Chip'
import { MessagePreviewCard } from '../MessagePreviewCard'
import type { MemberProfileChatTarget } from '../MemberProfileCard'
import { useAgentSessionEntry } from '../session-watch/useAgentSessionRow'
import { useRowFit } from '../../hooks/useRowFit'

export type { RunningToken } from '../../lib/runningToken'

interface RunningTokenBarProps {
  tokens: RunningToken[]
  onTokenClick?: (id: string) => void
  /** The card's top line opens the agent's session, through the same entry as its profile card's 发消息 (own agents only). */
  onTokenOpen?: (target: MemberProfileChatTarget) => void
  /** 兼容既有 e2e/testid：DM 传 'agent-running-status'，群聊传 'group-agent-running-status'。 */
  testId?: string
  /** 悬停 token 弹出的 MessagePreview 读哪个 chat（#6357）；null = 不弹。 */
  previewChatId: string | null
}

// 自包含样式（:hover 卡 + 流光 + 展开卡入场需 CSS，注入一次；同时只有一个运行条实例=DM 或群聊，不重复）。
const STYLE = `
.rtb-bar{position:relative;display:flex;align-items:center;gap:8px;padding:var(--spacing-sm) 0;font-size:var(--font-caption);color:var(--muted-fg);white-space:nowrap;flex-shrink:0}
.rtb-tok{display:inline-flex;align-items:center;gap:7px;flex-shrink:0;min-width:0;max-width:100%;border:0;padding:0;background:transparent;color:inherit;font:inherit;white-space:nowrap;cursor:default}
.rtb-tok[data-clickable=true]{cursor:pointer}
.rtb-tok[data-folded]{position:absolute;left:0;top:0;visibility:hidden}
/* Keep the first full-width pill and the overflow count on the same row. */
.rtb-tok:first-child:has(+ .rtb-tok[data-folded]){flex-shrink:1}
.rtb-pill{height:auto;gap:7px;padding:4px 8px;min-width:0;background:var(--card);box-shadow:var(--shadow-lift);color:inherit;font-weight:inherit}
.rtb-tok:focus-visible:not([data-pointer-focus]),.rtb-more:focus-visible:not([data-pointer-focus]),.rtb-otok:focus-visible:not([data-pointer-focus]){outline:none}
.rtb-nm{color:var(--muted-fg);min-width:0;overflow:hidden;text-overflow:ellipsis}
/* Three static 220%-wide repeats cover the original 160% → -60% sweep.
   Masks move 264% of the label width; glyphs move back by the same distance. */
.rtb-state{flex-shrink:0;display:inline-flex;align-items:center;gap:3px;font-weight:500;color:var(--muted-fg)}
@media(prefers-reduced-motion:reduce){.rtb-state{flex-shrink:0;display:inline-flex;align-items:center;gap:3px;font-weight:500;color:var(--muted-fg)}}
.rtb-more{color:var(--text-secondary);flex-shrink:0;border:0;padding:0;background:transparent;font:inherit;cursor:pointer}
.rtb-ov{pointer-events:auto;display:flex;flex-direction:column;gap:8px;width:var(--anchor-width);max-width:var(--available-width);max-height:min(40dvh,var(--available-height));overflow-y:auto;overscroll-behavior:contain;background:var(--popover);border-radius:var(--radius-surface);box-shadow:var(--shadow-lift);padding:8px;font-size:var(--font-caption);color:var(--muted-fg)}
.rtb-og{display:flex;flex-wrap:wrap;gap:8px}
.rtb-oh{width:100%;padding:0 4px;color:var(--text-secondary)}
.rtb-otok{display:inline-flex;align-items:center;gap:6px;flex-shrink:0;min-width:0;max-width:100%;border:0;padding:0;background:transparent;color:inherit;font:inherit;white-space:nowrap;cursor:default}
.rtb-otok[data-clickable=true]{cursor:pointer}
.rtb-tok,.rtb-otok{-webkit-touch-callout:none;-webkit-user-select:none;user-select:none}
/* 运行条那一行不接指针(ChatBottomDock),只有 pill 和 +N 接。 */
.rtb-tok,.rtb-more{pointer-events:auto}
/* @@@card-arrival - a pill that comes into a bar already on screen fades in and settles 4px (opacity + translate only). */
@keyframes rtb-arrive{from{opacity:0;translate:0 4px}}
.rtb-tok[data-arriving] .rtb-pill{animation:rtb-arrive var(--dur-slow) var(--ease) both}
@media(prefers-reduced-motion:reduce){.rtb-tok[data-arriving] .rtb-pill{animation:none}}
`

/** 会话为运行条预留固定高度，显示和隐藏时内容不跳动。 */
// Owner 10-25: reserve the running row so pill appearance, count and name length cannot shift the layout.
const PILL_GAP_PX = 8
export function RunningBarSlot({ children }: { children: ReactNode }) {
  return <div data-running-bar-slot="" className="flex h-[42px] shrink-0 items-center"><div data-running-bar-content="" className="w-full">{children}</div></div>
}
// 每条运行条一张悬停卡(产品统一的行悬浮卡,components/ui/RowHoverCard.tsx):停够才开、换 pill 即换、离开即收、移进卡不收。
// 溢出列表里的 pill 是另一枚触发点(key 带 more: 前缀):同一个 agent 在运行条里还留着一枚折叠起来量宽度的,两枚 ❌ 同时认领一张卡。
function RunningTokenItem({
  token,
  overflow = false,
  folded = false,
  arriving = false,
  onTokenClick,
  card,
  previewChatId,
  onTokenOpen,
}: {
  token: RunningToken
  overflow?: boolean
  folded?: boolean
  /** Came into a bar that was already showing (an agent starting here and now): it fades in, ❌ the ones there at open. */
  arriving?: boolean
  onTokenClick?: (id: string) => void
  onTokenOpen?: (target: MemberProfileChatTarget) => void
  card: RowHoverCardController
  previewChatId: string | null
}) {
  const { t } = useTranslation('agents')
  const identity = useAvatarIdentity(token.id)
  const previewName = resolveAgentRunningDisplayName(token.name)
  const displayName = useShownAgentName({ name: previewName, createdAt: identity?.created_at ?? undefined })
  const labelName = shownAs(displayName, useContactAliases()[token.id])
  const stateWord = t(`runtime.stateWord.${token.stateKey}`)
  const key = overflow ? `more:${token.id}` : token.id
  const mobile = useMobileShell()
  const pill = useRef<HTMLButtonElement | null>(null)
  const { dismiss, ...hover } = useRowHoverCardTrigger(card, key, !mobile && previewChatId !== null)
  const open = useRowHoverCardOpen(card, key)
  const longPress = useLongPress(() => card.open(key))
  const session = useAgentSessionEntry(onTokenOpen && token.mine ? token.id : null)
  const openSession = onTokenOpen && session ? () => {
    dismiss()
    onTokenOpen({ id: token.id, displayName, avatar: token.avatarUrl, email: null, bio: null, type: 'agent', session })
  } : undefined
  const pillStyle = overflow ? { className: 'rtb-otok', avatar: 16, align: 'center' } as const
    : { className: 'rtb-tok', avatar: 'xs', align: 'start' } as const
  const foldedData = folded ? '' : undefined
  // 单击仍然是 @;卡只由悬停、键盘焦点或手机长按打开。
  const pressHandlers = mobile
    ? { ...longPress, onContextMenu: (event: MouseEvent) => event.preventDefault() }
    : {
        ...hover,
        onFocus: (event: FocusEvent<HTMLButtonElement>) => { if (previewChatId !== null && event.currentTarget.matches(':focus-visible')) card.open(key) },
        onBlur: dismiss,
      }
  return (
    <>
      <ButtonPrimitive
        ref={pill}
        className={pillStyle.className}
        // A folded pill stays only to be measured: it is hidden, so its highlight would animate where nothing can show it.
        data-folded={foldedData}
        data-arriving={arriving || undefined}
        data-animation-off={foldedData}
        data-clickable={onTokenClick ? 'true' : 'false'}
        data-message-preview-trigger={token.id}
        aria-label={t('runtime.viewDetails', { name: labelName, status: stateWord })}
        {...pressHandlers}
        onClick={() => onTokenClick?.(token.id)}
      >
        <Chip appearance="filled" className="rtb-pill" data-chat-dock-obstacle="">
          <Avatar name={labelName} avatarUrl={token.avatarUrl} seed={token.avatarSeed} size={pillStyle.avatar} isAgent />
          <span className="rtb-nm">{labelName}</span>
          <span className="rtb-state"><CLISpinner className="rtb-glyph" /></span>
        </Chip>
      </ButtonPrimitive>
      {open && previewChatId ? (
        <RowHoverCard card={card} rowKey={key} anchor={() => pill.current} side="top" align={pillStyle.align} label={labelName}>
          <MessagePreviewCard chatId={previewChatId} token={token} displayName={previewName} open onOpenSession={openSession} />
        </RowHoverCard>
      ) : null}
    </>
  )
}

// +N 溢出：Base UI Popover 负责悬停意图/点按(触屏)/Escape/点外关闭/焦点移到别处关闭；键盘焦点落到 +N 也展开。
function MoreOverflow({
  anchor,
  tokens,
  onTokenClick,
  onTokenOpen,
  card,
  previewChatId,
}: {
  anchor: RefObject<HTMLDivElement | null>
  tokens: RunningToken[]
  onTokenClick?: (id: string) => void
  onTokenOpen?: (target: MemberProfileChatTarget) => void
  card: RowHoverCardController
  previewChatId: string | null
}) {
  const { t } = useTranslation('agents')
  // Why the panel is open (Base UI's reason), null when closed: only a panel the pointer's hover opened goes away by hover.
  const [opened, setOpened] = useState<string | null>(null)
  const popup = useRef<HTMLDivElement | null>(null)
  const groups = [
    { label: t('runtime.groupMine'), tokens: tokens.filter((token) => token.mine) },
    { label: t('runtime.groupOthers'), tokens: tokens.filter((token) => !token.mine) },
  ].filter((group) => group.tokens.length > 0)
  // 只有一组时组名是废话,不画。
  const labeled = groups.length > 1
  const trigger = useRef<HTMLButtonElement | null>(null)
  // A pill in this panel has its card outside the panel (the card is portaled). The pointer moving into that card leaves the
  // panel, but it is still looking at one of the panel's agents: a panel hover opened stays while that card is open, and goes
  // with it when the card closes with the pointer outside both. A panel a tap, click or key opened stays until dismissed,
  // also when its card closes because the agent moved up into the bar.
  // Picking an agent (a tap or click is an @) is done with the panel. A hover-opened panel has no focus-out close in Base UI,
  // so the pick closes it here rather than leaving it to the composer taking focus.
  const pick = onTokenClick && ((id: string) => { setOpened(null); onTokenClick(id) })
  // On a phone the card is portaled beside the panel, not inside it, and a long press can move focus into the card (Android
  // focuses what the finger holds, and the card opens over it): focus going into the open card is not focus leaving the panel.
  const intoCard = (event: Event) => {
    const to = (event as { relatedTarget?: EventTarget | null }).relatedTarget
    return to instanceof Element && to.closest(`[data-row-hover-card="${card.list}"]`) !== null
  }
  const pillCardOpen = () => card.activeKey?.startsWith('more:') === true
  useEffect(() => {
    if (opened !== 'trigger-hover') return
    return card.subscribe(() => {
      if (!pillCardOpen() && !popup.current?.matches(':hover') && !trigger.current?.matches(':hover')) setOpened(null)
    })
  })
  return (
    <Popover.Root open={opened !== null} modal={false} onOpenChange={(next, details) => {
      if (!next && pillCardOpen() && (details.reason === 'trigger-hover' || (details.reason === 'focus-out' && intoCard(details.event)))) {
        details.cancel()
        return
      }
      setOpened(next ? details.reason : null)
    }}>
      <Popover.Trigger
        ref={trigger}
        className="rtb-more"
        openOnHover
        delay={0}
        closeDelay={200}
        aria-label={t('runtime.viewMore', { count: tokens.length })}
        onFocus={(event) => { if (event.currentTarget.matches(':focus-visible')) setOpened('trigger-focus') }}
      >
        <Chip appearance="filled" className="rtb-pill" data-chat-dock-obstacle="">+{tokens.length}</Chip>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner anchor={anchor} positionMethod="fixed" side="top" align="start" sideOffset={8} collisionPadding={8}>
          <Popover.Popup
            ref={popup}
            className="rtb-ov"
            initialFocus={false}
            finalFocus={false}
            role="dialog"
            aria-label={t('runtime.more')}
          >
            {groups.map((group) => (
              <div key={group.label} className="rtb-og" role="group" aria-label={labeled ? group.label : undefined}>
                {labeled && <div className="rtb-oh">{group.label}</div>}
                {group.tokens.map((token) => (
                  <RunningTokenItem key={token.id} token={token} overflow onTokenClick={pick} onTokenOpen={onTokenOpen} card={card} previewChatId={previewChatId} />
                ))}
              </div>
            ))}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}

export function RunningTokenBar({ tokens, onTokenClick, onTokenOpen, testId, previewChatId }: RunningTokenBarProps) {
  const [card] = useState(() => new RowHoverCardController('running-agent'))
  const boxRef = useRef<HTMLDivElement | null>(null)
  const ids = tokens.map(token => token.id).join(' ')
  const arriving = useArrivingTokens(tokens, previewChatId)
  const visible = useRowFit(boxRef, { items: '.rtb-bar > [data-message-preview-trigger]', more: '.rtb-more', gap: PILL_GAP_PX }, ids)
  const empty = tokens.length === 0
  if (empty) return null
  const overflow = tokens.slice(visible)
  return (
    <div ref={boxRef} data-testid={testId} style={{ flexShrink: 0, width: '100%', minWidth: 0 }}>
      <style>{STYLE}</style>
      <div className="rtb-bar">
        {tokens.map((t, i) => (
          <RunningTokenItem key={t.id} token={t} folded={i >= visible} arriving={arriving.has(t.id)} onTokenClick={onTokenClick} onTokenOpen={onTokenOpen} card={card} previewChatId={previewChatId} />
        ))}
        {overflow.length > 0 && <MoreOverflow anchor={boxRef} tokens={overflow} onTokenClick={onTokenClick} onTokenOpen={onTokenOpen} card={card} previewChatId={previewChatId} />}
      </div>
    </div>
  )
}

/** --dur-slow (tokens.css): how long a pill that arrived stays marked arriving, so a re-render does not cut its fade. */
const PILL_ARRIVAL_MS = 300

/** Tokens that came after this bar first showed its chat (not the ones already running when the chat opened). */
function useArrivingTokens(tokens: readonly RunningToken[], chatId: string | null): ReadonlySet<string> {
  // id → when it came in (0 = there when the chat opened).
  const seen = useRef<{ chatId: string | null; at: Map<string, number> } | null>(null)
  if (!seen.current || seen.current.chatId !== chatId) seen.current = { chatId, at: new Map(tokens.map(token => [token.id, 0])) }
  const now = Date.now()
  for (const token of tokens) if (!seen.current.at.has(token.id)) seen.current.at.set(token.id, now)
  return new Set(tokens.filter(token => now - (seen.current!.at.get(token.id) ?? 0) < PILL_ARRIVAL_MS).map(token => token.id))
}
