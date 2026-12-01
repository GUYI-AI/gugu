import { lazy, type ComponentPropsWithoutRef, type MouseEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { parseAttachmentContent } from '@gugu/core/shared/ui/attachmentModels'
import { widgetMessagePreview } from '@gugu/core/shared/ui/widgetModels'
import { refreshFailure, replica, useReplica, type Reading } from '../../lib/replica'
import { chatFileMetadata } from '../../lib/fileMetadataReplica'
import { readableTopic } from '../../lib/readableTopic'
import { messageById } from '../../lib/messageById'
import { useChatStore } from '../../store/chatContext'
import { quotedContentView } from '../chat/quotedContent'
import { quoteSummary } from '../chat/quoteSummary'
import { GroupFileName } from './GroupFileName'
import { MentionPill } from './MentionPill'
import { linkPillTarget } from './linkPills'
import { conversationLink, groupFileLink, parseShortRef } from '@gugu/core/shared/ui/guguLink'
import type { ChatItem, Device, MessageItem } from '@gugu/core/shared/types/chat'
import { messagesByIdPrefix } from '../../lib/messageIdPrefix'
import { shownMemberName } from '../../lib/memberFallbackName'
import type { DisplayIdentity } from '../../lib/displayIdentity'
import { followLink } from '../../lib/guguLinks'
import { DropdownMenu, MenuItem } from '../ui/Menu'
import { Bot, ListChecks, MessageSquare, Reply, User, Users } from '@/lib/icons'
import { deviceSessionsOf, directoryRows, unreadDevices, useDeviceSessions, useDirectoryDevices, type DeviceSessions } from '../../session/shared/remote-sessions/session-directory'
import { idPrefixMatches } from '@gugu/core/shared/idPrefix'
import { RowHoverCardController } from '../ui/rowHoverCardController'
import { useChatPreviewHover } from '../chatPreviewHover'
import { useRowPreviewHover } from '../rowPreviewHover'
import type { SessionLinkSubject } from '../SessionLinkCard'

/** A chat or topic link's hover card: that chat's last messages (Obsidian's page preview). One open at a time. */
const chatLinkPreviewCard = new RowHoverCardController('chat-link')
/** A session link's hover card: the session's identity card, as its sidebar row shows it. One open at a time. */
const sessionLinkCard = new RowHoverCardController('session-link')
// Loaded on the first hover: the card draws the session page's identity rows, which a link does not otherwise need.
const SessionLinkCard = lazy(() => import('../SessionLinkCard').then((module) => ({ default: module.SessionLinkCard })))

// Reads are key-only replicas (lib/replica).
const linkedMessagePrefix = replica({ name: 'link-pill-message-prefix', scope: 'account', keep: 5 * 60_000,
  read: (accountId, chatId: string, prefix: string) => messagesByIdPrefix(chatId, prefix, accountId) })

/**
 * Each kind's mark: one line glyph in the text's colour, nothing else (owner 2026-11-16: no faces in a pill). A kind gets a
 * mark only where its words alone do not say what it is — a message's words read like any text, a task title like a
 * name, a group's name like a topic's.
 */
const MESSAGE_MARK = <Reply size={12} />
const TOPIC_MARK = <MessageSquare size={12} />
const GROUP_MARK = <Users size={12} />
const PERSON_MARK = <User size={12} />
const AGENT_MARK = <Bot size={12} />
const TASK_MARK = <ListChecks size={12} />

type DrawProps = {
  href: string
  onClick: (event: MouseEvent) => void
  children: ReactNode
  rest?: Omit<ComponentPropsWithoutRef<'a'>, 'href' | 'title' | 'onClick' | 'children' | 'className'>
}

/**
 * A chat link drawn in place as the file mention chip: a file by its name, a group or topic as `# name`, a message as
 * `sender: its first words`, each read as the person reading. Until the read answers it shows the link's own words; a
 * target that read cannot show is greyed, with the reason on hover. Drawn only where it can read (Markdown's LinkPillGate).
 */
export function LinkPill({ messageChat, ...props }: DrawProps & { accountId: string; messageChat?: string }) {
  const target = linkPillTarget(props.href)
  if (target?.kind === 'file') return <FilePill {...props} itemId={target.itemId} version={target.version} />
  if (target?.kind === 'msg') return messageChat ? <MessagePrefixPill {...props} chatId={messageChat} prefix={target.prefix} /> : <>{props.children}</>
  if (target?.kind === 'chat') return <ChatPill {...props} chatId={target.chatId} messageId={target.messageId} />
  if (target?.kind === 'session') return <SessionPill {...props} sessionId={target.sessionId} />
  return <>{props.children}</>
}

function FilePill({ href, onClick, children, rest, itemId, version }: DrawProps & { accountId: string; itemId: string; version?: number }) {
  const { t } = useTranslation('messaging')
  const reading = useReplica(chatFileMetadata, [itemId, version ?? null])
  const file = reading.state === 'value' ? reading.value : null
  const ready = file?.status === 'ready' ? file.revision : null
  // A failed read, or one again failing over the name read before (it stays drawn): greyed with the reason (❌ drawn as current).
  const reason = refreshFailure(reading) ? t('attachmentView.fileUnavailable')
    : file && file.status !== 'ready' ? t(file.status === 'gone' ? 'attachmentView.fileGone' : file.status === 'expired' ? 'attachmentView.fileExpired' : 'attachmentView.fileMissing')
      : ready?.source === 'local' && ready.host_online === false ? t('attachmentView.holderOffline', { machine: ready.host_label ?? t('attachmentView.holderMachine') }) : null
  // Named the way the file list names it (GroupFileName, 摩擦单 F39): the file's own name once read, the link's words before.
  const name = ready?.file_name ?? (typeof children === 'string' ? children : null)
  return <MentionPill href={href} file={name ?? ''} title={reason ?? ready?.file_name ?? ''} unavailable={reason !== null} onClick={onClick} rest={rest}>
    {name !== null ? <GroupFileName name={name} /> : children}
  </MentionPill>
}

/**
 * `msg:<prefix>` in a message (owner 2026-11-16), resolved in that message's own chat: one match is that message's pill
 * and opens it like any message link; several offer the candidates; none stays the words as written, saying so on hover.
 */
function MessagePrefixPill({ href, onClick: _unresolved, children, rest, accountId, chatId, prefix }: DrawProps & { accountId: string; chatId: string; prefix: string }) {
  const { t } = useTranslation('messaging')
  const { identitiesById } = useChatStore('identitiesById')
  const reading = useReplica(linkedMessagePrefix, [chatId, prefix])
  const found = reading.state === 'value' ? reading.value : null
  if (found?.length === 1) {
    const href = conversationLink(chatId, found[0]!.id)
    return <ChatPill href={href} onClick={(event) => { event.preventDefault(); openMessage(found[0]!) }} rest={rest} accountId={accountId} chatId={chatId} messageId={found[0]!.id}>{children}</ChatPill>
  }
  if (found?.length === 0 || reading.state === 'error') return <span title={t('linkPill.noSuchMessage', { prefix: `msg:${prefix}` })}>{children}</span>
  if (!found) return <>{children}</>
  return <SeveralPill href={href} icon={MESSAGE_MARK} title={t('linkPill.severalMessages', { count: found.length, prefix: `msg:${prefix}` })}
    label={t('linkPill.messages', { count: found.length })}
    choices={found.map((row) => ({ key: row.id, label: messageLabel(row, t, identitiesById[row.sender_user_id ?? '']?.display_name), open: () => openMessage(row) }))} />
}

/** Several a short id names: the same pill as one, saying how many; it opens the candidates (owner 2026-11-16: one look). */
function SeveralPill({ href, icon, title, label, choices }: { href: string; icon: ReactNode; title: string; label: string; choices: Array<{ key: string; label: string; open: () => void }> }) {
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger nativeButton={false} render={(props) => (
        <MentionPill href={href} icon={icon} title={title} rest={props}
          onClick={(event) => { event.preventDefault(); props.onClick?.(event as never) }}>
          {label}
        </MentionPill>
      )} />
      <DropdownMenu.Content className="max-w-[360px]">
        {choices.map((choice) => <MenuItem key={choice.key} onClick={choice.open}>{choice.label}</MenuItem>)}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  )
}

/**
 * Opening a message from its pill: a message that is a file opens that file, as its file link would (an image in the
 * viewer, over the chat), since the pill names it by the file; any other message is gone to in its chat.
 */
function openMessage(row: MessageItem): void {
  if (row.file_item_id) followLink(groupFileLink(row.file_item_id, { version: row.file_version }), { message: row })
  else followLink(conversationLink(row.chat_id, row.id))
}

/** A message as a pill names it: `sender: its first words`. */
/** A message link names who said it the way the bubble does: a removed sender keeps its name, marked removed (#4028). */
const senderOf = (identity: DisplayIdentity | undefined): string | undefined => identity && shownMemberName(identity.display_name, identity.removed_at)

function messageLabel(row: MessageItem, t: ReturnType<typeof useTranslation<'messaging'>>['t'], sender: string | undefined): string {
  const words = quoteSummary(parseAttachmentContent(row.content)?.fileName ?? quotedContentView(widgetMessagePreview(row.content) ?? row.content).text)
  return sender ? t('linkPill.message', { sender, words }) : words
}

function ChatPill({ href, onClick, children, rest, chatId, messageId }: DrawProps & { accountId: string; chatId: string; messageId?: string }) {
  const { t } = useTranslation('messaging')
  const { chats, identitiesById } = useChatStore('chats', 'identitiesById')
  const joined = chats.find(row => row.id === chatId)
  const topic = useReplica(readableTopic, messageId || joined ? null : [chatId])
  const reading = useReplica(messageById, messageId ? [messageId] : null)
  const message = { data: reading.state === 'value' ? reading.value : undefined, isError: refreshFailure(reading) !== null, isSuccess: reading.state === 'value' }
  const { label, icon, unavailable, open } = messageId
    ? messagePillProjection(message, chatId, children, identitiesById, onClick, t)
    : chatPillProjection(joined, topic, children, identitiesById, onClick, t)
  // A chat the reader is in previews its last messages on hover (no native tooltip over it); a message link names its message already.
  const previewed = messageId ? undefined : chats.find(row => row.id === chatId)
  const preview = useChatPreviewHover(chatLinkPreviewCard, previewed, 'bottom')
  return <>
    <MentionPill href={href} icon={icon} title={previewed ? undefined : unavailable ? t('linkPill.unavailable') : typeof label === 'string' ? label : ''} unavailable={unavailable} onClick={open}
      rest={{ ...rest, ...preview.hover }}>{label}</MentionPill>
    {preview.card}
  </>
}

type LinkPillTranslate = ReturnType<typeof useTranslation<'messaging'>>['t']
type LinkPillIdentities = Readonly<Record<string, DisplayIdentity>>

function messagePillProjection(
  message: { data: MessageItem | null | undefined; isError: boolean; isSuccess: boolean }, chatId: string, children: ReactNode,
  identitiesById: LinkPillIdentities, onClick: DrawProps['onClick'], t: LinkPillTranslate,
) {
  let label = children
  let open = onClick
  // The same checks as opening the link (useLinkNavigation): a live message in that chat.
  const row = message.data && message.data.chat_id === chatId && !message.data.retracted_at ? message.data : null
  const unavailable = message.isError || (message.isSuccess && !row)
  if (row) label = messageLabel(row, t, row.sender_user_id ? senderOf(identitiesById[row.sender_user_id]) : undefined)
  if (row?.file_item_id) open = (event) => { event.preventDefault(); openMessage(row) }
  // A read that fails over a previously read name keeps that name, greyed.
  if (unavailable && !row) label = t('linkPill.messageUnavailable')
  return { label, icon: unavailable ? null : MESSAGE_MARK, unavailable, open }
}

function chatPillProjection(
  joined: ChatItem | undefined, topic: Reading<ChatItem | null>, children: ReactNode,
  identitiesById: LinkPillIdentities, onClick: DrawProps['onClick'], t: LinkPillTranslate,
) {
  const listed = joined ?? (topic.state === 'value' ? topic.value : null)
  if (!listed) {
    const unavailable = topic.state !== 'unknown'
    return { label: unavailable ? t('linkPill.chatUnavailable') : children, icon: null, unavailable, open: onClick }
  }

  // A group, a topic, a direct chat with a person or with an agent: the glyph the kind is drawn with, never a face.
  const peer = listed.peer_user_id ? identitiesById[listed.peer_user_id] : undefined
  // A direct chat is named by the one on the other side, as the chat list names it.
  const label = listed.kind === 'group' || listed.kind === 'topic' ? listed.name : peer?.display_name ?? listed.name
  const icon = listed.kind === 'topic' ? TOPIC_MARK : listed.kind === 'group' ? GROUP_MARK
    : listed.kind === 'ai' || peer?.type === 'agent' ? AGENT_MARK : PERSON_MARK
  return { label, icon, unavailable: false, open: onClick }
}

/** SessionPill's read of the session directory: the sessions its link names, and whether that is still being read. */
function sessionLinkListing(devices: readonly Device[], live: Readonly<Record<string, DeviceSessions>>, short: boolean, sessionId: string) {
  const rows = directoryRows(devices, live)
  // Only the short form is a prefix: a link names its session whole.
  const found = (short ? idPrefixMatches(sessionId, rows, (row) => row.session.conversationId).map(([, row]) => row) : rows.filter((row) => row.session.conversationId === sessionId))
    .map(({ deviceId, session }): SessionLinkSubject => {
      // Where it runs, as the directory knows it: its workspace, else its project's folder on that machine.
      const device = devices.find((row) => row.device_id === deviceId)
      const project = device ? deviceSessionsOf(device, live).projects.find((row) => row.id === session.projectId) : undefined
      return { id: session.conversationId, title: session.title, deviceId, deviceLabel: device?.label ?? deviceId, workspacePath: session.cwd, projectPath: project?.path }
    })
  // No machines yet: the account's device list has not arrived (it always holds this one), so nothing was read.
  return { found, reading: found.length === 0 && (devices.length === 0 || unreadDevices(devices, live).length > 0) }
}

/**
 * A session (a task), by its link or `session:<id or prefix>`: the task mark and its title. Found where a click finds it:
 * the account's session directory (every machine's list, this computer's included — the one remote hosts and the task
 * tab read; ❌ a second read of this machine's list), matched as every short id is (idPrefix.ts). Several offer the
 * candidates; greyed only once every machine that could list it has been read and none does; until then it shows the
 * link's own words. The one session it names shows its identity card on hover (SessionLinkCard), from the same row.
 */
function SessionPill({ href, onClick, children, rest, sessionId }: DrawProps & { accountId: string; sessionId: string }) {
  const { t } = useTranslation('messaging')
  const devices = useDirectoryDevices()
  const short = parseShortRef(href) !== null
  const listed = useDeviceSessions((live) => sessionLinkListing(devices, live, short, sessionId))
  // A Ctrl/Cmd-click opens it beside what the screen view shows, as every link and row does (Markdown's besideLink).
  const open = (id: string, beside = false) => followLink({ kind: 'session', sessionId: id, ...(beside ? { beside: true as const } : {}) })
  // The one session it names shows its identity card on hover (no native tooltip over it); several have no card.
  const one = listed.found.length === 1 ? listed.found[0] : undefined
  const preview = useRowPreviewHover(sessionLinkCard, one, (card) =>
    <SessionLinkCard card={card.card} rowKey={card.rowKey} anchor={card.anchor} session={card.subject} side="bottom" />)
  if (listed.found.length > 1) {
    return <SeveralPill href={href} icon={TASK_MARK} title={t('linkPill.severalSessions', { count: listed.found.length, prefix: `session:${sessionId}` })}
      label={t('linkPill.sessions', { count: listed.found.length })}
      choices={listed.found.map((row) => ({ key: row.id, label: row.title, open: () => open(row.id) }))} />
  }
  const unavailable = !one && !listed.reading
  return <>
    <MentionPill href={href} icon={unavailable ? null : TASK_MARK} title={unavailable ? t('linkPill.unavailable') : undefined}
      unavailable={unavailable} onClick={short && one ? (event) => { event.preventDefault(); open(one.id, event.metaKey || event.ctrlKey) } : onClick} rest={{ ...rest, ...preview.hover }}>{one?.title ?? (unavailable ? t('linkPill.sessionUnavailable') : children)}</MentionPill>
    {preview.card}
  </>
}
