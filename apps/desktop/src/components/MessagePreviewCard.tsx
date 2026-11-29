// @@@6357 working 栏悬浮卡 MessagePreview:版式照 assistant-ui SharedConversation,浮层档 tokens,
// 承载信息的字只用 --text-primary / --text-secondary(tertiary 过不了 AA)。
import { metadataSeparator } from '@/i18n/format'
import { useEffect } from 'react'
import { useShownAgentName } from '@/hooks/useShownAgentName'
import { useTranslation } from 'react-i18next'
import type { MessagePreviewEntry } from '@gugu/session-core/session-record/message-preview'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { useChatStore } from '../store/chatContext'
import { useDevicesStore } from '../store/devicesContext'
import { messageById } from '../lib/messageById'
import { readRevisionResourceKey } from '../lib/accountRevisionCoordinator'
import { useReplicas } from '../lib/replica'
import { Avatar } from './Avatar'
import { Button } from './ui/Button'
import { RefreshFailed } from './ui/RefreshFailed'
import { formatRelativeTime } from '../lib/relativeTime'
import { useAgentMessagePreview } from '../hooks/useAgentMessagePreview'
import type { RunningToken } from './RunningTokenBar'
import { useActivityPreviewText } from '../hooks/useActivityPreviewText'
import { hasPreviewActivity } from '@gugu/session-core/session-record/preview-activity'

// Base UI supplies the anchor/visual-viewport budget for both phone presses and desktop hover. The surface (face, radius,
// lift) is the row hover card's (components/ui/RowHoverCard.tsx); this only lays out what is on it.
export const MESSAGE_PREVIEW_STYLE = `
.mp-card{max-height:min(60dvh,calc(var(--available-height) - env(safe-area-inset-top) - env(safe-area-inset-bottom)));width:340px;max-width:calc(100vw - 32px);display:flex;flex-direction:column;overflow:hidden;white-space:normal;color:var(--text-primary)}
.mp-mono{font-family:var(--font-mono,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);font-size:var(--font-caption);letter-spacing:-0.01em;color:var(--text-secondary)}
.mp-hd{flex-shrink:0;display:flex;align-items:center;gap:10px;padding:14px 16px 12px}
button.mp-hd{width:100%;border:0;border-radius:0;font:inherit;color:inherit;text-align:left}
.mp-hd-col{display:flex;flex-direction:column;min-width:0;flex:1}
.mp-name{font-size:var(--font-body);font-weight:500}
.mp-name,.mp-meta{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mp-turns{min-height:0;overflow-y:auto;overscroll-behavior:contain;border-top:1px solid var(--border-color);display:flex;flex-direction:column;gap:10px;padding:14px 16px}
/* Newest last, opened scrolled to it (ChatPreviewCard): its children come newest first. */
.mp-turns[data-newest-last]{flex-direction:column-reverse}
.mp-text{font-size:var(--font-body);line-height:1.625;color:var(--text-secondary);overflow-wrap:anywhere}
.mp-note{font-size:var(--font-caption);color:var(--text-secondary)}
.mp-now{display:flex;align-items:center;gap:6px;font-size:var(--font-caption)}
.mp-prompt{margin-left:auto;max-width:85%;border-radius:16px;padding:8px 12px;background:color-mix(in srgb,var(--text-primary) 6%,transparent)}
.mp-prompt-who{display:block;font-size:var(--font-caption);color:var(--text-secondary)}
.mp-prompt-body{font-size:var(--font-body);line-height:1.625;color:var(--text-primary);display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere;white-space:pre-wrap}
.mp-prompt[data-preview-prompt=elsewhere] .mp-prompt-body,.mp-prompt[data-preview-prompt=failed] .mp-prompt-body{color:var(--text-secondary)}
`

type PromptMessage = Pick<MessageItem, 'id' | 'sender_user_id' | 'content' | 'retracted_at'>

/**
 * prompt 正文按 id 以我自己的身份取(messageById,走 RLS):已经在手里的那几条(当前线 / 话题里的消息)直接用。
 * undefined = 还在取;null = 我读不到(别的 chat、不是给我的悄悄话);Error = 没读到(❌ 当成读不到,永远画占位)。
 * 撤回是一条 message_deleted 修订:卡片上的那几条重读。
 */
function usePromptMessages(
  ids: readonly string[],
  loaded: readonly MessageItem[],
): (id: string) => PromptLookup | undefined {
  const { subscribeAccountRevision } = useChatStore('subscribeAccountRevision')
  const byId = new Map<string, PromptMessage>(loaded.map((message) => [message.id, message]))
  const missing = ids.filter((id) => !byId.has(id))
  const readings = useReplicas(messageById, missing.map((id) => [id] as [string]))
  const missingKey = missing.join(',')
  useEffect(() => missingKey ? subscribeAccountRevision('message_deleted', (operations) => {
    const shown = new Set(missingKey.split(','))
    for (const operation of operations) {
      if (operation.event !== 'message_deleted') continue
      const { entityId } = readRevisionResourceKey(operation.payload, 'message_deleted')
      if (entityId && shown.has(entityId)) void messageById.refresh(entityId)
    }
  }) : undefined, [missingKey, subscribeAccountRevision])
  const read = new Map(missing.map((id, index) => [id, readings[index]!]))
  return (id) => {
    const shown = byId.get(id)
    if (shown) return { message: shown, failed: null }
    const reading = read.get(id)
    if (!reading || reading.state === 'unknown') return undefined
    return reading.state === 'error' ? { message: reading.error, failed: null } : { message: reading.value, failed: reading.error }
  }
}

/** message: Error = 没读到;failed = 读到过、重读(撤回后)没读到:照画读到的那份,并说重读失败。 */
type PromptLookup = { message: PromptMessage | null | Error; failed: Error | null }

type Block =
  /** message 为 null = 看卡的人读不到这条输入,画占位;Error = 没读到,照实说。 */
  | { kind: 'prompt'; id: string; message: PromptMessage | null | Error; failed: Error | null }
  | { kind: 'text'; id: string; text: string }
  | { kind: 'activity'; id: string; text: string }
  | { kind: 'tools'; id: string; parts: { state: string; count: number }[] }

/** 条目 → 版块:prompt 读得到画正文、读不到或没有 id 画占位,还在取的先不画;连续工具并成一行、按类别合计。 */
const promptIdOf = (messageId: string) => messageId.replace(/^msg:/, '')

function toBlocks(entries: readonly MessagePreviewEntry[], lookup: (id: string) => PromptLookup | undefined, activityText: ReturnType<typeof useActivityPreviewText>): Block[] {
  const blocks: Block[] = []
  const activities = new Set<string>()
  for (const entry of entries) {
    const label = entry.kind !== 'tool' ? activityText(entry.activity) : null
    if (label !== null) {
      const key = `${entry.kind !== 'tool' ? entry.activity?.id : entry.id}:${label}`
      if (!activities.has(key)) blocks.push({ kind: 'activity', id: entry.id, text: label })
      activities.add(key)
      continue
    }
    if (entry.kind === 'prompt') {
      const found = entry.messageId ? lookup(promptIdOf(entry.messageId)) : { message: null, failed: null }
      if (found === undefined) continue
      const { message, failed } = found
      const readable = message instanceof Error ? message : message && message.content && !message.retracted_at ? message : null
      blocks.push({ kind: 'prompt', id: entry.id, message: readable, failed })
    } else if (entry.kind === 'tool') {
      const last = blocks[blocks.length - 1]
      const same = last?.kind === 'tools' ? last.parts.find((part) => part.state === entry.state) : undefined
      if (same) same.count += entry.count
      else if (last?.kind === 'tools') last.parts.push({ state: entry.state, count: entry.count })
      else blocks.push({ kind: 'tools', id: entry.id, parts: [{ state: entry.state, count: entry.count }] })
    } else {
      blocks.push({ kind: 'text', id: entry.id, text: entry.truncated ? `…${entry.text}` : entry.text })
    }
  }
  return blocks
}

function BlockView({ block, senderName }: { block: Block; senderName: (id: string | null) => string }) {
  const { t } = useTranslation('agents')
  if (block.kind === 'activity') return <div className="mp-mono" data-preview-entry="activity">{block.text}</div>
  if (block.kind === 'prompt') {
    if (block.message instanceof Error) {
      return (
        <div className="mp-prompt" data-preview-entry="prompt" data-preview-prompt="failed">
          <div className="mp-prompt-body">{t('runtime.messagePreview.promptFailed')}</div>
        </div>
      )
    }
    if (!block.message) {
      return (
        <div className="mp-prompt" data-preview-entry="prompt" data-preview-prompt="elsewhere">
          <div className="mp-prompt-body">{t('runtime.messagePreview.promptElsewhere')}</div>
          <RefreshFailed error={block.failed} />
        </div>
      )
    }
    return (
      <div className="mp-prompt" data-preview-entry="prompt">
        <span className="mp-prompt-who">{senderName(block.message.sender_user_id)}</span>
        <div className="mp-prompt-body">{block.message.content}</div>
        <RefreshFailed error={block.failed} />
      </div>
    )
  }
  if (block.kind === 'text') {
    return (
      <div className="mp-text" data-preview-entry="text">
        {block.text}
      </div>
    )
  }
  return (
    <div className="mp-mono" data-preview-entry="tool">
      {block.parts
        .map((part) => t('runtime.messagePreview.toolCount', { state: t(`runtime.stateWord.${part.state}`), count: part.count }))
        .join(metadataSeparator())}
    </div>
  )
}

export function MessagePreviewCard({
  chatId,
  token,
  displayName: rawDisplayName,
  open,
  onOpenSession,
}: {
  chatId: string
  token: RunningToken
  displayName: string
  /** 开着才订阅。 */
  open: boolean
  /** Given when the agent has a session this person can open: the top line (who, state, tool calls) opens it. */
  onOpenSession?: () => void
}) {
  const { t } = useTranslation('agents')
  const state = useAgentMessagePreview(chatId, token.id, open)
  const preview = state.status === 'live' && state.preview.activityVersion === 1
    && state.preview.entries.every(entry => entry.kind === 'tool' || hasPreviewActivity(entry)) ? state.preview : null
  const activityText = useActivityPreviewText()
  // 宿主没应答 / 离线时说是哪台机器:自己账号的机器有名字,别人的机器只说「它所在的电脑」。
  const { devices } = useDevicesStore()
  const hostDeviceId = state.status === 'unavailable' ? state.hostDeviceId : undefined
  const hostLabel = hostDeviceId ? devices.find(device => device.device_id === hostDeviceId)?.label.trim() : undefined
  const { messages, threadMessages, identitiesById } = useChatStore()
  const displayName = useShownAgentName({ name: rawDisplayName, createdAt: identitiesById[token.id]?.created_at ?? undefined })
  const promptIds = (preview?.entries ?? []).flatMap((entry) =>
    entry.kind === 'prompt' && entry.messageId && activityText(entry.activity) === null ? [promptIdOf(entry.messageId)] : [],
  )
  const lookupPrompt = usePromptMessages(promptIds, [...messages, ...threadMessages])
  const blocks = preview ? toBlocks(preview.entries, lookupPrompt, activityText) : []
  const senderIds = [...new Set(blocks.flatMap(block => block.kind === 'prompt' && block.message && !(block.message instanceof Error) && block.message.sender_user_id ? [block.message.sender_user_id] : []))]
  const senderNames = useShownAgentName(senderIds.map(id => ({ name: identitiesById[id]?.display_name ?? '', createdAt: identitiesById[id]?.type === 'agent' ? identitiesById[id]?.created_at ?? undefined : undefined })))
  const senderName = (id: string | null) => id ? senderNames[senderIds.indexOf(id)] ?? '' : ''
  const rel = formatRelativeTime(token.lastActiveAt) ?? t('runtime.justNow')
  const meta = [
    t(`runtime.stateWord.${token.stateKey}`),
    token.toolCount > 0 ? `${token.toolCount} ${t('runtime.toolCallUnit')}` : null,
    rel,
  ]
    .filter(Boolean)
    .join(metadataSeparator())

  let note: string | null = null
  if (state.status === 'live' && !preview) note = t('runtime.messagePreview.unavailable')
  if (state.status === 'connecting' || state.status === 'idle') note = t('runtime.messagePreview.connecting')
  else if (state.status === 'unavailable' && (state.error === 'host_silent' || state.error === 'host_offline'))
    note = t(state.error === 'host_silent' ? 'runtime.messagePreview.hostSilent' : 'runtime.messagePreview.hostOffline', { machine: hostLabel || t('runtime.messagePreview.hostMachine') })
  else if (state.status === 'unavailable')
    note = t(state.error === 'record_not_found' ? 'runtime.messagePreview.recordNotFound' : 'runtime.messagePreview.unavailable')
  else if (preview && preview.entries.length === 0 && !preview.running) note = t('runtime.messagePreview.empty')

  let now: { key: string; label: string } | null = null
  if (preview?.running) now = { key: preview.now ?? 'writing', label: t(`runtime.stateWord.${preview.now ?? 'running'}`) }
  else if (preview && preview.entries.length > 0) now = { key: 'done', label: t('runtime.messagePreview.done') }

  const head = <>
    <Avatar name={displayName} avatarUrl={token.avatarUrl} seed={token.avatarSeed} size="xs" isAgent />
    <div className="mp-hd-col">
      <span className="mp-name">{displayName}</span>
      <span className="mp-mono mp-meta">{meta}</span>
    </div>
  </>
  return (
    <div
      className="mp-card"
      data-slot="message-preview"
      data-preview-status={state.status}
      data-preview-error={state.status === 'unavailable' ? state.error : undefined}
      data-preview-rev={preview ? String(preview.rev) : undefined}
    >
      <style>{MESSAGE_PREVIEW_STYLE}</style>
      {onOpenSession
        ? <Button variant="ghost" className="mp-hd" data-preview-open="" title={t('runtime.openSession')} onClick={onOpenSession}>{head}</Button>
        : <div className="mp-hd">{head}</div>}

      <div className="mp-turns" data-slot="message-preview-turns">
        {blocks.map((block) => <BlockView key={block.id} block={block} senderName={senderName} />)}
        {now ? (
          <div className="mp-now" data-preview-now={now.key}>
            <span className={preview?.running ? 'rtb-state' : 'mp-note'}>{now.label}</span>
          </div>
        ) : null}
        {note ? <div className="mp-note">{note}</div> : null}
      </div>
    </div>
  )
}
