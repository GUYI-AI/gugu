import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { parseAttachmentContent, type ParsedAttachment } from '@gugu/core/shared/ui/attachmentModels'
import { classifyFileLink } from '@gugu/core/shared/ui/guguLink'
import { parseComposerCard } from '@gugu/core/shared/ui/agentCardModels'
import { formatVoiceDuration, parseVoiceAttachmentContent } from '@gugu/core/shared/ui/voiceAttachmentModels'
import { supportNotice } from '@/features/support/customerSupport'
import { useSupport } from '@/features/support/supportContext'
import { SupportNoticeCard } from '@/features/support/SupportNoticeCard'
import { openSenderFile } from '@/lib/openMessageSender'
import { Markdown } from '../markdown/Markdown'
import type { MemberProfileCardModel } from '../MemberProfileCard'
import { ComposerCardView, PendingAgentCardView } from './ComposerCardView'
import { MediaAttachmentBubble } from './MediaAttachmentBubble'
import { MessageAlbumBubble } from './MessageAlbumBubble'
import { useMessageAlbum } from './MessageAlbumContext'
import { MessageReferenceContent } from './MessageReferenceContent'
import { parseQuotedContent, partialQuotedContent } from './messageQuoteContent'
import { AppInstallCardView } from './AppInstallCardView'
import { QuestionCardView } from './QuestionCardView'
import type { MentionRender } from './useMentionRender'
import { WidgetBubble } from './WidgetBubble'
import { MessageAnnotations } from './MessageAnnotations'
import { MessageQuoteFrame } from './MessageQuoteFrame'
import { AiWritten } from './aiWritten'
import { InlineFluentText, StandaloneFluentEmoji } from './FluentEmoji'
import { standaloneMessageEmoji } from './fluentEmojiMessage'
import { fluentEmojiAsset } from '@gugu/session-chat-ui/fluent-emoji-assets'

/**
 * What one message says, drawn by its content_type: card, question, widget, attachment (voice / media), text.
 * The frame around it (avatar, sender, time, read receipt, reactions, menus) belongs to whoever hosts it.
 * One kind of message has this one renderer; a new kind is added here, not in a host.
 */
type MessageBodyProps = {
  message: MessageItem
  /** An agent wrote it: its file cards say so in the China edition. */
  byAgent?: boolean
  singleEmoji?: string | null
  /** Phone layout. */
  compact: boolean
  streaming?: boolean
  isGroup: boolean
  senderName: string
  /** Cards render their own timestamp and its actions. */
  time: ReactNode
  star?: ReactNode
  mention?: Pick<MentionRender, 'content' | 'mentionMarker' | 'selfSpans'>
  memberProfiles?: Record<string, MemberProfileCardModel>
  onOpenTopic?: (messageId: string) => void
  onOpenFile?: (meta: ParsedAttachment, message?: MessageItem) => void
  /** A link to a file in the sender's working folder. Default: open it through the sender; a task timeline opens it in that task. */
  onOpenWorkspaceFile?: (link: Extract<ReturnType<typeof classifyFileLink>, { kind: 'workspace-file' }>) => void
  onShowAnnotationSource?: (messageId: string) => void
}

/** A message's body; the comments it was sent with (on a send of several files, its captioned file's) are drawn above it. */
// The one place a message's file cards learn that an agent made the file. Callers can only judge that by who sent the
// message, which labels too much; once messages carry the server's own mark, it is read here.
export function MessageBody(props: MessageBodyProps) {
  return <AiWritten.Provider value={props.byAgent === true}><Body {...props} /></AiWritten.Provider>
}

function Body(props: MessageBodyProps) {
  const album = useMessageAlbum(props.message.id)
  const annotations = album ? album.find((member) => member.annotations?.length)?.annotations : props.message.annotations
  // @@@pending-agent-card - a card on its way is drawn as the card it will be (its type, when known, is its engine).
  const pending = props.message.local_agent_card
  if (pending) return <PendingAgentCardView messageId={props.message.id} text={props.message.content ?? ''} time={props.time} agentType={typeof pending === 'string' ? pending : undefined} />
  const unicode = props.singleEmoji === undefined ? standaloneMessageEmoji(props.message, props.streaming)?.unicode : props.singleEmoji
  const asset = unicode ? fluentEmojiAsset(unicode) : undefined
  const body = unicode && !annotations?.length
    ? (asset ? <StandaloneFluentEmoji unicode={unicode} asset={asset} /> : <span className="gg-message-single-emoji">{unicode}</span>)
    : <MessageBodyContent {...props} album={album} />
  if (!annotations?.length) return body
  // Comments sent without words are the whole message: no empty text under them.
  const words = props.message.content_type !== 'text' || !!props.message.content?.trim()
  return (
    <div className="flex min-w-0 max-w-full flex-col items-start gap-2" data-annotation-only={!words || undefined}>
      <MessageAnnotations annotations={annotations} mine={props.message.is_mine} chatId={props.message.chat_id} onShowSource={props.onShowAnnotationSource} />
      {words && body}
    </div>
  )
}

function MessageBodyContent({
  message: msg, compact, isGroup, senderName, time, star, mention, memberProfiles, album, onOpenTopic, onOpenFile, onOpenWorkspaceFile,
}: MessageBodyProps & { album: ReturnType<typeof useMessageAlbum> }) {
  const { t } = useTranslation('messaging')
  const notice = supportNotice(useSupport(), msg)
  if (notice) return <SupportNoticeCard notice={notice} time={time} star={star} />
  const card = msg.content_type === 'card' ? parseComposerCard(msg.content) : null
  if (card?.type === 'app-install') return <AppInstallCardView card={card} message={msg} time={time} mobile={compact} />
  if (card?.type === 'question') return <QuestionCardView card={card} agentUserId={msg.sender_user_id ?? ''} time={star ? <span className="msg-card-time">{time}{star}</span> : time} mobile={compact} />
  if (card) return <ComposerCardView card={card} messageId={msg.id} isMine={msg.is_mine} isGroup={isGroup} chatId={msg.chat_id} senderName={senderName} time={time} star={star} memberProfiles={memberProfiles} onOpenTopic={compact && onOpenTopic && card.type === 'task' ? () => onOpenTopic(msg.id) : undefined} onOpenFile={onOpenFile} />
  if (msg.content_type === 'widget') return <WidgetBubble message={msg} />
  if (msg.content_type === 'attachment') {
    if (album) return <MessageAlbumBubble members={album} isMine={msg.is_mine} chatId={msg.chat_id} senderName={senderName} onOpenFile={onOpenFile} mention={mention} />
    const voice = parseVoiceAttachmentContent(msg.content)
    if (voice) return <VoiceAttachmentBubble fileName={voice.fileName} durationMs={voice.durationMs} transcript={voice.transcript} isMine={msg.is_mine} />
    const media = parseAttachmentContent(msg.content, msg)
    if (media) return <div className="contents" data-message-file={msg.id}><MediaAttachmentBubble meta={media} message={msg} isMine={msg.is_mine} onOpenFile={onOpenFile ? (file) => onOpenFile(file, msg) : undefined} senderName={senderName} chatId={msg.chat_id} mention={mention} /></div>
    return <span style={{ color: 'var(--text-link)' }}>{t('message.attachment')}</span>
  }
  return <div style={compact ? { alignSelf: 'stretch', minWidth: 0, maxWidth: '100%' } : { display: 'contents' }}>{(() => {
    const partial = partialQuotedContent(msg)
    const raw = partial?.replyText ?? msg.content ?? ''
    const quoted = partial ? null : parseQuotedContent(raw)
    // Size the quote and reply separately so a long quote cannot stretch the reply's bubble.
    if (quoted && quoted.replyText) {
      return (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '4px' }}>
          <div className="gg-plain-reply" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}><PlainReply text={quoted.replyText} spans={mention?.selfSpans} /></div>
          <MessageQuoteFrame mine={msg.is_mine} head={quoted.senderName} text={quoted.quoteText} />
        </div>
      )
    }
    // #1515 段内软换行渲成 <br>:人手打的和 agent 发的一样(agent 群消息是给人在手机上看的,换行都是有意分行;与会话 transcript 一致)。
    // @@@2017 群内定向消息:渲染注入 nonce marker 后的正文(mention.content),并把本次 marker 传下 →
    // 只有被 to_user_ids 背书的 @Name 才渲成 mention;非群/whisper → content=undefined 用原始 raw、marker 空。
    return <MessageReferenceContent content={mention?.content ?? raw} chatId={msg.chat_id} slotMessageId={msg.id} renderText={content => <Markdown trust="chat" content={content} message={msg} onAccent={msg.is_mine} hardBreaks wholeNames={compact} messageChat={msg.chat_id} mentionMarker={mention?.mentionMarker} onOpenLink={href => {
      const link = classifyFileLink(href)
      if (link.kind !== 'workspace-file') return false
      if (onOpenWorkspaceFile) onOpenWorkspaceFile(link)
      else if (msg.sender_user_id) openSenderFile(msg.sender_user_id, isGroup ? msg.chat_id : undefined, link)
      else return false
      return true
    }} />} />
  })()}</div>
}

// A reply without a source link is plain text, including punctuation that would be Markdown elsewhere.
function PlainReply({ text, spans }: { text: string; spans: MentionRender['selfSpans'] }) {
  if (!spans?.length) return <InlineFluentText text={text} />
  const parts: ReactNode[] = []
  let cursor = 0
  for (const { start, end } of spans) {
    if (start > cursor) parts.push(<InlineFluentText key={cursor} text={text.slice(cursor, start)} />)
    parts.push(<span key={start} data-mention="self"><InlineFluentText text={text.slice(start, end)} /></span>)
    cursor = end
  }
  if (cursor < text.length) parts.push(<InlineFluentText key={cursor} text={text.slice(cursor)} />)
  return parts
}

function VoiceAttachmentBubble({
  fileName,
  durationMs,
  transcript,
  isMine,
}: {
  fileName: string
  durationMs: number
  transcript: string
  isMine: boolean
}) {
  const { t } = useTranslation('messaging')
  const accentColor = isMine ? 'var(--text-on-bubble-strong)' : 'var(--text-link)'
  const barColor = isMine ? 'var(--text-on-bubble-muted)' : 'var(--text-quote-author)'

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: '148px', maxWidth: '220px' }}>
      <div
        aria-hidden="true"
        style={{
          display: 'flex',
          alignItems: 'flex-end',
          gap: '3px',
          height: '20px',
          padding: '2px 0',
        }}
      >
        {[8, 14, 11, 17].map((height, idx) => (
          <span
            key={idx}
            style={{
              width: '3px',
              height: `${height}px`,
              borderRadius: 'var(--radius-capsule)',
              background: barColor,
            }}
          />
        ))}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 }}>
        <span style={{ fontSize: 'var(--font-body)', fontWeight: 600, color: accentColor }}>
          {t('message.voice', { duration: formatVoiceDuration(durationMs) })}
        </span>
        <span
          style={{
            fontSize: 'var(--font-caption)',
            opacity: 0.72,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            maxWidth: '160px',
          }}
        >
          {fileName}
        </span>
        <span
          style={{
            fontSize: 'var(--font-caption)',
            opacity: 0.82,
            lineHeight: 1.4,
            display: '-webkit-box',
            WebkitBoxOrient: 'vertical',
            WebkitLineClamp: 2,
            overflow: 'hidden',
            maxWidth: '160px',
          }}
        >
          {transcript}
        </span>
      </div>
    </div>
  )
}
