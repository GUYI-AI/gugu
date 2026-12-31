import { edition } from '@gugu/edition/renderer'
import { IdentityDetail } from '@/components/IdentityDetail'
import { groupAvatarColors } from '@gugu/core/shared/ui/groupAvatar'
import { useAvatarTheme } from '../../lib/avatarTheme'
import { useTranslation } from 'react-i18next'
import { Chip } from '../ui/Chip'
import { Button } from '../ui/Button'
import { useAuth } from '../../store/auth'
import { memberNameHue } from '../../lib/memberNameHue'
import type { MemberProfileCardModel } from '../MemberProfileCard'
import type { ActiveMemberProfile, MemberProfileHandle } from '../memberProfileModels'
import { Popover } from '../ui/Popover'
import { fmtMsgTime } from './messageRowTime'
import './messageBubbleChrome.css'
import { useMessageSenderTarget } from './MessageSenderContext'
import { openMessageSender } from '../../lib/openMessageSender'
import { shownMemberName } from '../../lib/memberFallbackName'
import { shownAs } from '../../lib/contactDisplayName'
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { WebhookSenderName } from './WebhookSenderCard'
import { useGroupBot } from './useGroupBots'

// 气泡自己的「谁说的 / 什么时候」(owner 10-25「名字进气泡、时间进右下角」,照 Telegram):
// 名字在气泡第一行、小一号、按这个人的颜色;时间在气泡右下角,和最后一行正文同一行。
// #3934 Webhook 不是人:名字取一个固定色相(设计稿),旁边一直带「Webhook」标签。
const WEBHOOK_NAME_HUE = 250
const PHONE_CHAT_AGENT_NAME_HUE = 200

// @@@owner-fit-batch: one pre-paint observer measures all rows before any write. Measuring each row immediately after
// the previous row wrote forced per-message layout, ~0.5 s of a 2 s conversation switch in the owner's profile.
let ownerFit: ResizeObserver | undefined
function ownerFitObserver(): ResizeObserver {
  return ownerFit ??= new ResizeObserver((entries) => {
    const rows = [...new Set(entries.map((entry) => entry.target.closest<HTMLElement>('.msg-sender')))].filter((row) => row !== null)
    const hidden = rows.map(ownerLabelOverflows)
    rows.forEach((row, index) => row.toggleAttribute('data-owner-hidden', hidden[index]))
  })
}

function ownerLabelOverflows(row: HTMLElement): boolean {
  const name = row.querySelector<HTMLElement>('.msg-sender-name')
  const owner = row.querySelector<HTMLElement>('[data-message-agent-owner]')
  if (!name || !owner) return false
  const text = document.createRange(); text.selectNodeContents(name)
  const gap = parseFloat(getComputedStyle(row).columnGap)
  const available = row.clientWidth - text.getBoundingClientRect().width - gap
  // Keep a readable ellipsis and its padding, or hide the entire secondary label.
  return available < parseFloat(getComputedStyle(owner).fontSize) + 2 * gap
}

function useSenderProfile(phone: boolean | undefined) {
  const managed = edition.account.useManaged()
  return !phone || (managed && edition.shell.chrome?.senderProfile)
}

function senderDetail(id: string | null, unavailable: boolean, member: MemberProfileCardModel | null) {
  return unavailable || member?.removedAt ? null : <IdentityDetail id={id} placement="sender" />
}

/** 群聊组首显示身份名和悬停归属；移除状态直接进名字。桌面名字同头像打开名片，手机按原路径跳转。 */
// #4028 Removed identities must say “（已移除）” in the name. The hover label cannot carry that state on its own.
export function BubbleSender({ chatId, member, displayName, senderId, profile, webhook, phoneChat }: { chatId: string; member: MemberProfileCardModel | null; displayName?: string; senderId: string | null; profile?: { handle: MemberProfileHandle; payload: ActiveMemberProfile } | null; webhook?: { chatId: string; id: string } | null; phoneChat?: boolean }) {
  const { t } = useTranslation('messaging')
  const { user } = useAuth()
  const target = useMessageSenderTarget()
  const showProfile = useSenderProfile(phoneChat)
  const theme = useAvatarTheme()
  const rowRef = useRef<HTMLDivElement>(null)
  const name = shownMemberName(shownAs(displayName ?? member?.displayName ?? '', member?.alias), member?.removedAt)
  const hue = webhook ? WEBHOOK_NAME_HUE : phoneChat && member?.type === 'agent' && !member.removedAt ? PHONE_CHAT_AGENT_NAME_HUE : memberNameHue(senderId)
  // A group bot (gugu-dev#2745) carries 「机器人」 where an agent carries its owner.
  const bot = useGroupBot(webhook ? null : chatId, senderId)
  const tag = (() => {
    return webhook || member?.removedAt || member?.type !== 'agent' ? null
      : bot ? t('message.botTag')
      : member.ownerUserId && member.ownerUserId === user?.id ? t('message.myAgentTag')
      : member.ownerAlias || member.ownerDisplayName ? t('message.agentOwnerTag', { owner: member.ownerAlias || member.ownerDisplayName })
      : t('message.agentOwnerUnavailableTag')
  })()
  useLayoutEffect(() => {
    const row = rowRef.current
    const name = row?.querySelector<HTMLElement>('.msg-sender-name')
    if (!row || !name || !row.querySelector('[data-message-agent-owner]')) return
    const observer = ownerFitObserver()
    observer.observe(row); observer.observe(name)
    return () => { observer.unobserve(row); observer.unobserve(name) }
  }, [tag, name, target])
  const senderLabel = () => {
    if (webhook) return <WebhookSenderName chatId={webhook.chatId} webhookId={webhook.id} name={name} />
    const label = <span className="msg-sender-name" data-private-name={member?.alias ? '' : undefined}>{name}</span>
    if (profile && showProfile) return <Popover.Trigger handle={profile.handle} payload={profile.payload} className="msg-sender-name msg-sender-link" onClick={event => event.stopPropagation()}>{label}</Popover.Trigger>
    return target ? <Button variant="ghost" size="sm" className="msg-sender-name msg-sender-link" onClick={event => { event.stopPropagation(); openMessageSender(target) }}>{label}</Button> : label
  }
  return (
    <div ref={rowRef} data-message-who="true" data-message-sender-name="true" className="msg-sender" style={{ '--member-hue': hue, '--phone-member-ink': phoneChat && !webhook && senderId ? groupAvatarColors(senderId, theme).color : undefined } as React.CSSProperties}>
      {senderLabel()}
      {senderDetail(senderId, Boolean(webhook || bot), member)}
      {webhook ? <Chip appearance="filled" data-message-webhook-tag="true">{t('message.webhookTag')}</Chip> : null}
      {tag && <Chip appearance="filled" data-message-agent-owner={bot ? undefined : 'true'} data-message-bot-tag={bot ? 'true' : undefined} data-private-name={!bot && member?.ownerAlias ? '' : undefined}>{tag}</Chip>}
    </div>
  )
}

/** 气泡右下角的时间。inline = 和最后一行正文同一行(正文末尾由 .gg-md-tail-room 留出位子);否则单独占气泡最后一行。 */
export function BubbleTime({ iso, isMine, inline, hideTime, star, phoneTail }: { iso: string; isMine: boolean; inline: boolean; hideTime?: boolean; star?: ReactNode; phoneTail?: boolean }) {
  return <>
    {(!hideTime || star) && <span data-message-time="true" data-mine={isMine || undefined} data-inline={inline || undefined} className="msg-time">{star}{!hideTime && fmtMsgTime(iso)}</span>}
    {phoneTail && <svg className="phone-bubble-tail" viewBox="0 0 6 10" aria-hidden="true"><path d="M6 0C6 5 4.2 8.5 0 10h6Z" /></svg>}
  </>
}

// @@@1345 已读进度圆环：环填充比例=read/total。空环=已发出无人读(#5649 起渲染)；部分=进度弧；满=实心 + 对比色勾。@@@live-accent (Refs #6105) 弧与满环从 --primary(#fff/#000)改到 --live:「已读完成」是 live 态,画的是真实读数不是装饰灯。
export function ReadReceiptRing({ read, total, phoneChat = false }: { read: number; total: number; phoneChat?: boolean }) {
  const frac = total > 0 ? Math.max(0, Math.min(1, read / total)) : 0
  const size = phoneChat ? 16 : 15
  const center = size / 2
  const r = phoneChat ? 6.75 : 5.5
  const circ = 2 * Math.PI * r
  const full = frac >= 1
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} fill="none" aria-hidden="true">
      {/* @@@1483 Keep the visible faint-fg track for unread/partial progress. A signed full phone mark is just disk + check. */}
      {(!phoneChat || !full) && <circle cx={center} cy={center} r={r} fill="none" stroke="var(--faint-fg)" strokeWidth="1.5" />}
      {frac > 0 && !full && (
        <circle
          cx={center}
          cy={center}
          r={r}
          fill="none"
          stroke="var(--live)"
          strokeWidth="1.5"
          strokeDasharray={circ}
          strokeDashoffset={circ * (1 - frac)}
          strokeLinecap="round"
          transform={`rotate(-90 ${center} ${center})`}
        />
      )}
      {full && (
        <>
          <circle cx={center} cy={center} r={phoneChat ? 8 : r + 0.4} fill="var(--live)" />
          {/* 勾用 --primary-fg(=--primary-fg)：两侧主题各自落在背景那一端,画在 --live 上都够对比。❌ 别用恒 #fff 的 surface-white,深色侧白勾压亮蓝会糊 */}
          <path d={phoneChat ? 'm4.6 8.2 2.2 2.2 4.6-4.6' : 'M5 7.6l1.8 1.8 3.3-3.6'} stroke="var(--primary-fg)" strokeWidth={phoneChat ? 2.4 : 1.5} strokeLinecap="round" strokeLinejoin="round" />
        </>
      )}
    </svg>
  )
}
