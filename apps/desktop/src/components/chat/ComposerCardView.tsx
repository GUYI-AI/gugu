import { useContext, useEffect, useState, type ReactNode } from 'react'
import { EdgeTrace } from '@/components/ui/EdgeTrace'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { presentAgentStatus } from '@gugu/core/shared/agentStatusPresentation'
import type { ComposerCard, QuestionCard, AppInstallCard, AgentCard } from '@gugu/core/shared/ui/agentCardModels'
import type { ParsedAttachment } from '@gugu/core/shared/ui/attachmentModels'
import { resolveFileMimeType } from '@gugu/core/shared/ui/attachmentModels'
import { attachmentKind } from '@gugu/core/shared/ui/attachmentType'
import { readFileLinkLines, type FileLinkLine } from '@gugu/core/shared/ui/fileLinkLines'
import { FileMark } from '@gugu/session-ui/file-mark'
import { composerCardCopy } from '../../lib/composerCardCopy'
import type { AgentDisplayStatus } from '@gugu/core/shared/types/chat'
import { Check, Clock, Sparkles } from '@/lib/icons'
import { AgentHarnessIcon, EngineIcon } from '../AgentHarnessIdentity'
import { AgentFace } from '../AgentFace'
import { useAgentDisplayStatuses } from '../../hooks/useAgentDisplayStatus'
import { useShownAgentName } from '../../hooks/useShownAgentName'
import { useAvatarIdentity } from '../../lib/avatarIdentity'
import { myAgentJoinRequests } from '../../lib/agentJoinRequests'
import { refreshStrictly } from '../../lib/contactsReplicas'
import { useReplica } from '../../lib/replica'
import { thisDeviceId } from '../../store/thisDevice'
import { useDevicesStore } from '../../store/devicesContext'
import { useChatStore } from '../../store/chatContext'
import { useAuth } from '../../store/auth'
import type { MemberProfileCardModel } from '../MemberProfileCard'
import { openAgentCardSession } from './openAgentCardSession'
import { AgentStatusGlyph } from '../../session/renderer/lib/components/agent-status-indicator'
import { ProductTourCardResult } from '@/lib/productTourTask'
import { creditExhaustionPrompt } from '@/lib/billing/creditExhaustion'
import '../productTour/product-tour.css'
import { InlineAction } from '../settings/addServer/InlineAction'
import { agentCardBirth } from '../../lib/messages/pendingAgentCardBridge'

/**
 * 卡的记号:Agent 卡 画接手那个 agent 的引擎字形(和侧栏会话行同一枚),已安排卡画一枚钟。
 * 不知道是哪个 agent(引用块里引卡的是人)时画一枚通用的星。
 */
function ComposerCardMark({ type, agentUserId, size }: { type: ComposerCard['type']; agentUserId: string | null; size: number }) {
  if (type === 'schedule') return <Clock size={size} />
  return agentUserId ? <AgentHarnessIcon agentId={agentUserId} size={size} /> : <Sparkles size={size} />
}

/** 引用块里的卡头「✳ 新任务」(agent 回群时引的是它那张卡):引的那一条是谁的不用说,卡上写着。 */
export function ComposerCardHead({ type, agentUserId }: { type: ComposerCard['type']; agentUserId: string | null }) {
  const { t } = useTranslation('messaging')
  return (
    <span className="inline-flex items-center gap-1 align-middle">
      <ComposerCardMark type={type} agentUserId={agentUserId} size={12} />
      {t(composerCardCopy[type].head)}
    </span>
  )
}

/**
 * gugu-dev#181 Agent 卡 / 已安排卡:是什么(右上时刻)、原话、文件名(有附件时)、交给谁(行尾状态与侧栏同一套读数)。
 * 量值照聊天里的兄弟卡(App 安装包卡:12px 圆角、1px 边、12px 内边距、行距 8px);❌ 上下两截、❌ 另起状态条。
 */
export function ComposerCardView({ card, messageId, isMine, isGroup, chatId, senderName, time, star, memberProfiles, onOpenTopic, onOpenFile }: {
  card: Exclude<ComposerCard, QuestionCard | AppInstallCard>
  /** The card's message: a card this device just sent plays its arrival (`CardArrival`). */
  messageId?: string
  isMine: boolean
  isGroup: boolean
  chatId: string
  senderName: string
  /** 这个群现在的成员(随群的名单格更新,@@@roster-changes):接手的 agent 坐进来了,卡上就没有「等待」。 */
  memberProfiles?: Record<string, MemberProfileCardModel>
  /** 发出的时刻(卡头右上;群里自己发的那条没有名字时刻那一行)。 */
  time: ReactNode
  star?: ReactNode
  /**
   * 手机:点 Agent 卡 = 切到它那枚页签(它开在这张卡上的话题;owner 10-26「任务那枚页签 = 话题,从 Agent 卡 开」)。
   * 谁的卡都能点 —— 话题跟着群,群里的人都看得见;过程在派它的那台电脑上,话题里是它每一轮说的话。
   */
  onOpenTopic?: () => void
  /** A chat's file opener (MessageBubble's): a task's attachments are files in its agent's DM folder, opened by id. */
  onOpenFile?: (file: ParsedAttachment) => void
}) {
  const { t } = useTranslation('messaging')
  const { user } = useAuth()
  const { session, agent, owned } = agentCardAssignment(card, memberProfiles, user?.id, isMine)
  const { identity, agentName } = useAgentCardIdentity(session)
  const place = useAgentCardPlace(session, owned, agent?.ownerDisplayName || senderName)
  const join = useMyAgentJoin(agentCardJoinChat(chatId, owned, isGroup, agent), session?.agentUserId ?? null)
  const status = useAgentDisplayStatuses(session ? [session.agentUserId] : [])[session?.agentUserId ?? '']
  // A task's files are folder files linked after its words (`fileLinkLines`): drawn under the words, not as them.
  const words = readFileLinkLines(card.text)
  const guide = useContext(ProductTourCardResult)
  const issue = guide?.cardId === messageId ? guide : undefined
  const failure = issue?.offline ? t('message.sendStatus.failure.hostOffline') : issue?.failure
  return (
    <ComposerCardFrame
      cardType={card.type}
      // 卡上记着接手的是哪种 agent(贴卡时写下的),谁看都画这一枚;没记的老卡画通用的星 —— ❌ 去查这个 agent 现在看不看得到。
      mark={agentCardMark(session)}
      title={agentCardTitle(card, t)}
      time={time}
      star={star}
      text={words.text}
      onOpen={agentCardOpenAction(session, owned, place.local, onOpenTopic)}
      links={!!failure || (!!onOpenFile && !!session && words.lines.some(line => line.itemId !== null))}
      arrivalId={messageId}
    >
      {agentCardFiles(session ? words.lines : [], t, onOpenFile)}
      {agentCardRecipient(session, owned, place.label, identity, agentName, join, issue?.offline ? undefined : status, t)}
      {failure && <TourCardFailure text={failure} recharge={issue?.recharge} offline={issue?.offline} />}
    </ComposerCardFrame>
  )
}

export function TourCardFailure({ text, recharge, offline }: { text: string; recharge?: true; offline?: true }) {
  const action = recharge ? creditExhaustionPrompt().action : undefined
  const [before, after] = action ? text.split(action.label, 2) : [text]
  return <span data-tour-card-failure="" className="product-tour-card-failure" data-offline={offline || undefined} onClick={event => event.stopPropagation()}>
    {before}{action && after !== undefined && <InlineAction onClick={action.onClick}>{action.label}</InlineAction>}{after}
  </span>
}

function agentCardAssignment(
  card: Exclude<ComposerCard, QuestionCard | AppInstallCard>, memberProfiles: Record<string, MemberProfileCardModel> | undefined,
  currentUserId: string | undefined, isMine: boolean,
) {
  const session = card.type === 'task' ? card : null
  const agent = session && memberProfiles?.[session.agentUserId]
  const owned = agent?.ownerUserId ? agent.ownerUserId === currentUserId : isMine
  return { session, agent, owned }
}

function useAgentCardIdentity(session: AgentCard | null) {
  const identity = useAvatarIdentity(session?.agentUserId ?? '')
  const agentName = useShownAgentName({
    name: identity?.display_name ?? session?.agentName ?? '',
    agentType: session?.agentType,
    createdAt: identity?.created_at ?? undefined,
  })
  return { identity, agentName }
}

function agentCardJoinChat(chatId: string, owned: boolean, isGroup: boolean, agent: MemberProfileCardModel | null | undefined) {
  const seated = !!agent && agent.membership !== 'former'
  return owned && isGroup && !seated ? chatId : null
}

function agentCardMark(session: AgentCard | null) {
  return session ? (session.agentType ? <EngineIcon engine={session.agentType} size={13} /> : <Sparkles size={13} />) : <Clock size={13} />
}

function agentCardTitle(card: Exclude<ComposerCard, QuestionCard | AppInstallCard>, t: TFunction<'messaging'>) {
  return card.type === 'task' ? t('message.agentCard.title') : `${t('message.agentCard.schedule')}: ${card.type === 'schedule' ? card.scheduleLabel : ''}`
}

function agentCardOpenAction(session: AgentCard | null, owned: boolean, local: boolean | null, onOpenTopic?: () => void) {
  const openable = session && (onOpenTopic || (owned && local !== null))
  return openable ? () => (onOpenTopic ? onOpenTopic() : openAgentCardSession(session, local === true)) : undefined
}

// One line a file: its type mark (a file card's), then its name cut at the end, whole on hover. A name cut short still
// says what kind of file it is, and the lines read apart from the words above. A line with no file (one that did not
// come along when the card was forwarded) says so and opens nothing.
function agentCardFiles(files: readonly FileLinkLine[], t: TFunction<'messaging'>, onOpenFile?: (file: ParsedAttachment) => void) {
  return files.length ? (
    <span className="flex flex-col text-[length:var(--font-caption)] text-[var(--muted-fg)]">
      {files.map((file, index) => {
        const mimeType = resolveFileMimeType({ name: file.name })
        const itemId = file.itemId
        const open = onOpenFile && itemId !== null && (() => onOpenFile({ kind: attachmentKind({ fileName: file.name, mimeType }), fileName: file.name, mimeType, sizeBytes: 0, source: { kind: 'item', itemId } }))
        const line = <><FileMark name={file.name} mime={mimeType} size={14} className="shrink-0" /><span className="min-w-0 truncate">{file.name}</span>
          {itemId === null && <span data-testid="agent-card-file-gone" className="shrink-0">· {t('attachmentView.fileGone')}</span>}</>
        const key = itemId ?? `gone:${index}`
        return open
          ? <span key={key} role="link" tabIndex={0} data-testid="agent-card-file" title={file.name} className="flex min-w-0 cursor-pointer items-center gap-1 hover:underline"
            onClick={event => { event.stopPropagation(); open() }} onKeyDown={event => { if (event.key === 'Enter') { event.stopPropagation(); open() } }}>{line}</span>
          : <span key={key} title={file.name} className="flex min-w-0 items-center gap-1">{line}</span>
      })}
    </span>
  ) : null
}

function agentCardRecipient(
  session: AgentCard | null, owned: boolean, label: string | null, identity: ReturnType<typeof useAvatarIdentity>,
  agentName: string, join: ReturnType<typeof useMyAgentJoin>, status: AgentDisplayStatus | undefined, t: TFunction<'messaging'>,
) {
  return session && !owned ? (
    <span className="break-words text-[length:var(--font-caption)] text-[var(--muted-fg)]">{label}</span>
  ) : session && (
    <AgentCardHandedTo
      agentName={agentName}
      agentUserId={session.agentUserId}
      note={join === 'pending' ? ` ${t('message.agentCard.awaitingApproval')}` : join === 'rejected' ? ` ${t('message.agentCard.rejected')}` : join === 'unknown' ? '' : label ? ` ${label}` : ''}
      mark={join ? null : <SessionStatusMark status={status} />}
    />
  )
}

/**
 * Agent 卡 / 已安排卡的那一面:卡头(记号、是什么、时刻)、原话,底下一行由调用方给。只管长相,❌ 读任何数据 ——
 * 群里的卡(ComposerCardView)和示例项目(#709)里那张预先写好的卡画的是同一面。
 */
export function ComposerCardFrame({ cardType, mark, title, time, star, text, onOpen, tour, links = false, arrivalId, children }: {
  cardType: ComposerCard['type']
  mark: ReactNode
  title: string
  time: ReactNode
  star?: ReactNode
  text: string
  /** 给了 = 整张卡可点(打开它的会话、话题或详情)。 */
  onOpen?: () => void
  /** 分步引导定位这张卡用的锚点。 */
  tour?: string
  /** The card holds its own links (a task's files): so it is not a button element around them. */
  links?: boolean
  /** The card's message id: drawn just after this device sent it, the card plays its arrival on itself. */
  arrivalId?: string
  children?: ReactNode
}) {
  const { t } = useTranslation('messaging')
  const interactiveTime = typeof time !== 'string' || links
  const Root = onOpen && !interactiveTime ? 'button' : 'div'
  const frame = (
    <Root
      type={Root === 'button' ? 'button' : undefined}
      role={onOpen && interactiveTime ? 'button' : undefined}
      tabIndex={onOpen && interactiveTime ? 0 : undefined}
      onKeyDown={onOpen && interactiveTime ? event => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); onOpen() } } : undefined}
      data-openable={!!onOpen || undefined}
      data-testid="composer-card"
      data-card-type={cardType}
      data-tour={tour}
      title={onOpen ? t('message.agentCard.open') : undefined}
      onClick={onOpen}
      className="relative box-border flex w-[300px] max-w-full flex-col gap-2 rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3 text-left data-[openable]:cursor-pointer data-[openable]:hover:border-[var(--border-strong)]"
    >
      <span className="flex h-6 items-center gap-2">
        <span aria-hidden className="grid size-6 shrink-0 place-items-center rounded-[var(--radius-document)] border border-[var(--border)]">
          {mark}
        </span>
        <span className="min-w-0 truncate text-[length:var(--font-body)] font-semibold">{title}</span>
        <span className="msg-composer-card-time ml-auto inline-flex shrink-0 items-center gap-1 text-[length:var(--font-caption)] text-[var(--muted-fg)]">{time}</span>
      </span>
      <span className="line-clamp-4 whitespace-pre-wrap break-words text-[length:var(--font-prose)] leading-[var(--lh-prose)]">{text}</span>
      {children}
      <CardArrival id={arrivalId} />
    </Root>
  )
  // The full card keeps its native topic button. The timestamp action is its sibling.
  return star ? <div className="msg-card-with-star">{frame}{star}</div> : frame
}

/** Agent 卡 最后一行「交给 谁 · 在哪 …… 状态」。 */
export function AgentCardHandedTo({ agentName, agentUserId, note, mark }: {
  agentName: string
  /** The agent, or null on a card drawn from its send before the host has made the agent (its face is a placeholder). */
  agentUserId: string | null
  note: string
  mark: ReactNode
}) {
  const { t } = useTranslation('messaging')
  return (
    <span className="flex h-5 min-w-0 items-center gap-2 text-[length:var(--font-caption)] text-[var(--muted-fg)]">
      <span className="shrink-0">{t('message.agentCard.handedTo')}</span>
      <span className="flex min-w-0 items-center gap-1">
        <AgentFace agentUserId={agentUserId} name={agentName} size={16} />
        <b className="truncate font-medium text-[var(--text-secondary)]">{agentName}</b>
      </span>
      <span className="min-w-0 truncate">{note}</span>
      <span className="ml-auto flex shrink-0 items-center">{mark}</span>
    </span>
  )
}

/**
 * 行尾那一格,和侧栏会话行同一枚字形(AgentStatusGlyph,同一个 presentAgentStatus):在跑 = 字形在转、后台在跑 = 同一个字形停住、
 * 需要你 = 感叹号字形、出错 = 红点;做完(空闲)= 勾;归档 / 离线不画。
 */
export function SessionStatusMark({ status }: { status: AgentDisplayStatus | undefined }) {
  const { t } = useTranslation('common')
  if (!status || status === 'pending' || status === 'starting' || status === 'resuming' || status === 'removed' || status === 'archived' || status === 'offline') return null
  if (status === 'idle') return <Check role="img" aria-label={t('agentStatus.idle')} size={14} className="text-[var(--muted-fg)]" />
  const presentation = presentAgentStatus({
    reading: status === 'parked' ? { status: 'working', detail: 'parked' } : { status, detail: null },
  })
  return <AgentStatusGlyph presentation={presentation} label={t(`agentStatus.${presentation.label}`)} />
}

/**
 * 卡上「在哪」:我的卡、会话就在这台电脑上 = 不写(点卡打开;卡就在它的群或对话里,原型里卡上只有三行);
 * 我在别的电脑上派的 = 那台电脑,名字和选择器、设备列表同一个(设备表的 label;卡上存的是派出时的名字,设备没了才用它);
 * 同事的卡 = 在他的电脑上(过程看不到,结果看群里)。
 */
function useAgentCardPlace(session: AgentCard | null, isMine: boolean, senderName: string): { local: boolean | null; label: string | null } {
  const { t } = useTranslation('messaging')
  // 这台电脑是哪一台:本机宿主说(IPC,❌ 等云端设备表 —— 离线或没读过时它是未知)。
  const self = useReplica(thisDeviceId, session && isMine ? [] : null)
  const { devices } = useDevicesStore()
  if (!session) return { local: false, label: null }
  if (!isMine) return { local: false, label: t('message.agentCard.onColleagueComputer', { name: senderName }) }
  // 还不知道这台是哪台:卡上不写「在哪」,也不能点(❌ 猜)。本机宿主答不出(error):按会话 id 打开,对哪台电脑都成立。
  if (self.state === 'unknown') return { local: null, label: null }
  if (self.state === 'error') return { local: false, label: null }
  const here = self.value
  if (here !== session.deviceId) return { local: false, label: here ? t('message.agentCard.onMachine', { machine: devices.find((device) => device.device_id === session.deviceId)?.label || session.machineLabel }) : null }
  return { local: true, label: null }
}

/**
 * 我的卡、agent 还没坐进这个群时:它的入群请求是待审还是被拒。请求一变,库给发起人发 friend_requests_changed,
 * 卡就跟着重读 —— 同意(它也随之坐进来)、拒绝都不用刷新页面。坐进来了就不读。还没读到 = 'unknown':卡上不写状态,
 * ❌ 先画「在哪」再跳成「待审批」。
 */
function useMyAgentJoin(chatId: string | null, agentUserId: string | null): 'pending' | 'rejected' | 'unknown' | null {
  const { subscribeAccountRevision } = useChatStore('subscribeAccountRevision')
  const reading = useReplica(myAgentJoinRequests, chatId && agentUserId ? [chatId] : null)
  useEffect(() => {
    if (!chatId || !agentUserId) return
    const refresh = () => refreshStrictly(myAgentJoinRequests, chatId)
    return subscribeAccountRevision('friend_requests_changed', refresh)
  }, [chatId, agentUserId, subscribeAccountRevision])
  if (!chatId || !agentUserId) return null
  if (reading.state !== 'value') return reading.state === 'unknown' ? 'unknown' : null
  const status = reading.value.get(agentUserId)
  return status === 'pending' || status === 'rejected' ? status : null
}

/** The arrival's length: the ink trace (2 × --dur-slow) and its settling (--dur-slow), tokens.css @@@card-arrival. */
const ARRIVAL_MS = 900

/**
 * @@@card-arrival - a card this device just sent draws itself in place (owner 12-05: it appears where it is, at once, like
 * any message; the motion is only on the card): an ink line traces its edge from the top-left, a light crosses its words,
 * then the line settles back into the grey edge and a faint halo fades. Played from the card's birth (agentCardBirth), so a
 * remount — the host's row taking the pending one over, the list recycling the row — goes on where it was, ❌ starts again;
 * after it, or on a card from elsewhere, nothing is drawn. Reduced motion draws none of it (tokens.css).
 */
function CardArrival({ id }: { id?: string }) {
  // Read once per mount: the animations start at mount, so their offset is how long ago the card was born at that moment —
  // ❌ re-read on a later render (the host's row taking over), which would push every animation ahead by that much again.
  const [elapsed] = useState(() => {
    const born = agentCardBirth(id)
    return born === null ? null : Date.now() - born
  })
  if (elapsed === null || elapsed >= ARRIVAL_MS) return null
  return (
    // The offset is set on the element as it is attached, before its first style is computed (❌ an inline style block).
    <span aria-hidden className="gg-card-arrival" ref={(node) => { node?.style.setProperty('--gg-arrival-elapsed', `${elapsed}ms`) }}>
      <span className="gg-card-arrival-halo" />
      <span className="gg-card-arrival-sheen"><i /></span>
      <EdgeTrace />
    </span>
  )
}

/**
 * A new-agent card from its send, before the host has written it (@@@pending-agent-card): the same frame, words and line as
 * the card the host will write; the agent is not named yet.
 */
export function PendingAgentCardView({ messageId, text, time, agentType }: { messageId: string; text: string; time: ReactNode; agentType?: string }) {
  const { t } = useTranslation('messaging')
  const { t: common } = useTranslation('common')
  const naming = common('agentName.naming')
  return (
    <ComposerCardFrame cardType="task" mark={agentType ? <EngineIcon engine={agentType} size={13} /> : <Sparkles size={13} />} title={t('message.agentCard.title')} time={time} text={readFileLinkLines(text).text} arrivalId={messageId}>
      <AgentCardHandedTo agentName={naming} agentUserId={null} note="" mark={null} />
    </ComposerCardFrame>
  )
}
