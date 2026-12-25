import { useGroupDisplayName } from '../hooks/useGroupDisplayName'
import { GroupInvitationRow } from './contacts/GroupInvitationsPanel'
import { ContactsPageFrame, ContactsPanelHeader } from './contacts/ContactsPageFrame'
import { Illustration } from './ui/Illustration'
import { PaneEmptyState } from './ui/PaneEmptyState'
import { messageForUser } from '../lib/userFacingError'
import { DetailFooter, RequestRow } from './requests/RequestRow'
import { Fragment, useState } from 'react'
import type { CSSProperties } from 'react'
import { useContactsStore } from '../store/contactsContext'
import { resolveOrLoud } from '@gugu/core/shared/resolveOrLoud'
import type { ContactGroupChat } from '@gugu/core/shared/types/contacts'
import { AUTOMATION_TEST_IDS } from '../lib/automationDom'
import { useTranslation } from 'react-i18next'
import { useChatStore } from '../store/chatContext'
import { useContactAliases } from '../hooks/useContactAliases'
import { shownAs } from '../lib/contactDisplayName'
import { chatService } from '../lib/chat'
import { rendererLogger } from '../lib/log'
import type { ManagedGroupJoinRequest } from '../lib/groupJoinRequests'
import { awaitsMe, friendRequestStatusKey, newestFirst, type FriendRequestEntry } from '../lib/requestHistory'
import { RequestDetailSheet } from './requests/RequestDetailSheet'
import { useBackLayer } from './ui/sheetStack'
import { AwaitingNetwork } from '@/components/connection/LinkDown'
import { ReadFailed } from '@/components/ui/ReadFailed'

const joinRequestLog = rendererLogger('contacts/group-join-requests')

// ── Shared inline styles ──────────────────────────────────────────────────────

// 与请求行(容器 8 + 行 8)同一条左边线。
const styleRowError: CSSProperties = { padding: '0 8px 8px', fontSize: 'var(--font-caption)', color: 'var(--danger-fg)' }

// ── Friend / Agent request item ───────────────────────────────────────────────

// 收到的与我发出的同一种行:收到的显示对方与附言(无附言用默认说明),我发出的显示对方与「我:附言」。
function FriendRequestItem({
  entry,
  onAccept,
  onReject,
  phone,
}: {
  entry: FriendRequestEntry
  phone: boolean
  onAccept: () => Promise<void>
  onReject: () => Promise<void>
}) {
  const { t } = useTranslation('contacts')
  const [loading, setLoading] = useState(false)
  const [open, setOpen] = useState(false)
  const { request: req, direction } = entry
  const peer = direction === 'received' ? req.sender : req.receiver
  const aliases = useContactAliases()
  const statusKey = friendRequestStatusKey(entry)
  const status = statusKey ? t(statusKey) : null

  const run = (action: () => Promise<void>) => () => {
    setOpen(false)
    setLoading(true)
    void action().finally(() => setLoading(false))
  }

  // "申请添加 Agent：<name>" for agent receiver, "Agent 加入请求" for agent sender,
  // "想加你为联系人" for plain human↔human requests.
  const context = direction === 'sent'
    ? t('friendRequests.sentByMe')
    : req.receiver?.type === 'agent'
      ? t('friendRequests.addAgent', { name: shownAs(req.receiver.display_name, aliases[req.receiver.id]) })
      : req.sender?.type === 'agent'
        ? t('friendRequests.agentJoin')
        : t('friendRequests.wantsContact')
  // @@@1505 有附言显附言，否则默认文案。用 ?.trim()|| 与 ContactsPanel 口径一致（空白串也回落）。
  const note = req.message?.trim() || null

  return (
    <>
      <RequestRow
        person={peer ? { name: shownAs(peer.display_name, aliases[peer.id]), avatarUrl: peer.avatar, seed: peer.id, isAgent: peer.type === 'agent' } : null}
        phone={phone}
        name={shownAs(resolveOrLoud(peer?.display_name, `friend-request ${direction} peer ${req.id}`), aliases[peer?.id ?? ''])}
        sub={note ? (direction === 'sent' ? t('friendRequests.myNote', { message: note }) : note) : context}
        createdAt={req.created_at}
        status={status}
        onOpen={() => setOpen(true)}
        selected={open}
        loading={loading}
        onAccept={run(onAccept)}
        onReject={run(onReject)}
        acceptLabel={t('friendRequests.accept')}
        rejectLabel={t('friendRequests.ignore')}
        acceptData={{
          'data-testid': AUTOMATION_TEST_IDS.contactsPendingRequestAcceptButton,
          'data-friend-request-id': req.id,
          'data-friend-request-receiver-id': req.receiver_id,
          'data-friend-request-receiver-type': req.receiver?.type ?? 'human',
        }}
        rowData={{ 'data-request-direction': direction, 'data-request-status': req.status }}
      />
      {open && peer ? (
        <RequestDetailSheet
          peer={peer}
          context={context}
          message={note}
          onClose={() => setOpen(false)}
          footer={<DetailFooter status={status} loading={loading} onAccept={run(onAccept)} onReject={run(onReject)} acceptLabel={t('friendRequests.accept')} rejectLabel={t('friendRequests.ignore')} />}
        />
      ) : null}
    </>
  )
}

// ── Group join request item ───────────────────────────────────────────────────

// @@@6418 我管理的群收到的入群申请(#858)。「谁想进哪个群」写在说明行里;有附言时附言跟在后面。
// 同意/拒绝走 decide_group_join —— 库里会按当下事实重判(人数上限、发起人是否还在群里),
// 被拒的原因已由 chatService 翻成产品文案(groupJoinError),这里原样展示,其余失败给通用文案。
function GroupJoinRequestItem({ request, phone, onDecided }: { request: ManagedGroupJoinRequest; phone: boolean; onDecided: () => Promise<void> }) {
  const { t } = useTranslation('contacts')
  const { identitiesById } = useChatStore('identitiesById')
  const [loading, setLoading] = useState(false)
  const [open, setOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const identityFor = (id: string) => Object.hasOwn(identitiesById, id) ? identitiesById[id] : undefined
  const requester = identityFor(request.requester_user_id)
  const aliases = useContactAliases()
  const groupName = useGroupDisplayName(request.group)
  const agentRequest = request.requester_type === 'agent' && request.requested_by_user_id
  const joinLine = agentRequest
    ? t('groupJoinRequests.agentRequestedBy', { owner: shownAs(resolveOrLoud(identityFor(agentRequest)?.display_name, `agent join requested by ${agentRequest}`), aliases[agentRequest]), group: groupName })
    : t('groupJoinRequests.wantsToJoin', { group: groupName })
  const note = request.message?.trim() || null
  const status = request.status === 'pending' ? null : t(request.status === 'accepted' ? 'groupJoinRequests.statusAccepted' : 'groupJoinRequests.statusRejected')

  const decide = async (accept: boolean) => {
    if (loading) return
    setOpen(false)
    setLoading(true)
    setError(null)
    try {
      await chatService.decideGroupJoin(request.id, accept)
      await onDecided()
    } catch (cause) {
      joinRequestLog.error({ requestId: request.id, chatId: request.group.id, error: String(cause) }, 'group join decision failed')
      setError(messageForUser(cause))
    } finally {
      setLoading(false)
    }
  }

  return <div data-testid="group-join-request" data-join-request-id={request.id}>
    <RequestRow
      person={{ name: shownAs(requester?.display_name ?? '', aliases[request.requester_user_id]), avatarUrl: requester?.avatar ?? null, seed: request.requester_user_id, isAgent: request.requester_type === 'agent' }}
      phone={phone}
      name={shownAs(resolveOrLoud(requester?.display_name, `group join requester ${request.requester_user_id}`), aliases[request.requester_user_id])}
      sub={note ? `${joinLine}: ${note}` : joinLine}
      createdAt={request.created_at}
      status={status}
      onOpen={() => setOpen(true)}
      selected={open}
      loading={loading}
      onAccept={() => { void decide(true) }}
      onReject={() => { void decide(false) }}
      acceptLabel={t('friendRequests.accept')}
      rejectLabel={t('groupJoinRequests.reject')}
      acceptData={{ 'data-testid': 'group-join-request-accept' }}
      rowData={{ 'data-request-status': request.status }}
    />
    {error ? <div role="alert" style={styleRowError}>{error}</div> : null}
    {open && requester ? (
      <RequestDetailSheet
        peer={requester}
        context={joinLine}
        message={note}
        onClose={() => setOpen(false)}
        footer={<DetailFooter status={status} loading={loading} onAccept={() => { void decide(true) }} onReject={() => { void decide(false) }} acceptLabel={t('friendRequests.accept')} rejectLabel={t('groupJoinRequests.reject')} />}
      />
    ) : null}
  </div>
}

// ── NewFriendsPanel (exported) ────────────────────────────────────────────────

// @@@add-friend-unify NewFriendsPanel 现在是纯「新的请求」面板——只看/处理收发的好友申请。
// 「搜索用户 → 发申请」已抽到 AddFriendSearch（由 ContactsPanel 的「添加联系人」路由复用），
// 两个意图各自一条链路：加号图标 → 搜索加人；此面板 → 请求收件箱。不再靠「搜索框是否有字」在同一
// 面板里切两种用途（那正是「点添加联系人却落到请求列表」的根因）。
// @@@1944 onBack 是移动 pane 流的 affordance：传了才渲染「返回」chevron 且真返回；
// 桌面 master-detail 常驻双栏不传 → 不渲染（控件要么真生效要么不渲染）。
// @@@one-timeline 好友 / Agent 申请(收发两个方向)、入群申请、群邀请是一张列表,按申请时间新的在前,桌面与手机同一张
// (owner msg:c0fe0890,取代 11-20 的分节版 msg:3626c999):❌ 页签、❌ 分节、❌ 等我处理的提前。行尾的时间与小铃铛同一种写法。
// 列表全部来自通讯录的读数(启动时与请求事件时读):打开这一页什么都不读,首帧就是全部。
export function NewFriendsPanel({ onOpenGroupChat, onBack }: { onOpenGroupChat?: (group: ContactGroupChat) => void; onBack?: () => void }) {
  const { t } = useTranslation('contacts')
  useBackLayer(onBack) // 手机整页:安卓返回键 = 左上返回
  const {
    friendRequests,
    groupInvitations,
    groupJoinRequests,
    groupJoinRequestsError,
    refreshGroupJoinRequests,
    requestsStatus,
    requestsError,
    refreshRequests,
    acceptRequest,
    rejectRequest,
  } = useContactsStore()
  const phone = Boolean(onBack)
  const pending = friendRequests.filter(awaitsMe).length
    + [...groupInvitations, ...groupJoinRequests].filter((request) => request.status === 'pending').length

  // 同意别人加我的 Agent 会建一个「主人 + Agent + 对方」小群,直接带过去;真人好友那一行就地变成「已添加」。
  const acceptFriendRequest = async (requestId: string) => {
    const result = await acceptRequest(requestId)
    if (result.kind !== 'group' || !result.chatId) return
    onOpenGroupChat?.({
      id: result.chatId,
      kind: result.kind,
      name: resolveOrLoud(result.name, `accepted group request ${result.chatId}`),
      avatar_url: null,
      is_muted: false,
    })
  }
  const rows = [
    ...friendRequests.map((entry) => ({ key: `friend:${entry.request.id}`, created_at: entry.request.created_at, node: (
      <FriendRequestItem
        entry={entry}
        phone={phone}
        onAccept={() => acceptFriendRequest(entry.request.id)}
        onReject={() => rejectRequest(entry.request.id)}
      />
    ) })),
    ...groupJoinRequests.map((request) => ({ key: `join:${request.id}`, created_at: request.created_at, node: <GroupJoinRequestItem request={request} phone={phone} onDecided={refreshGroupJoinRequests} /> })),
    ...groupInvitations.map((invitation) => ({ key: `invitation:${invitation.id}`, created_at: invitation.created_at, node: <GroupInvitationRow invitation={invitation} phone={phone} /> })),
  ].sort(newestFirst)

  const desktopFailures = <>
    {requestsStatus === 'error' ? (
      <ReadFailed kind="block" className="mt-4" message={messageForUser(new Error(requestsError ?? ''))} onRetry={() => void refreshRequests()} />
    ) : null}
    {groupJoinRequestsError ? (
      <ReadFailed kind="block" className="mt-4" message={messageForUser(new Error(groupJoinRequestsError))} onRetry={() => void refreshGroupJoinRequests()} />
    ) : null}
  </>
  const listUnread = requestsStatus === 'error' || Boolean(groupJoinRequestsError)
  const failures = !phone ? desktopFailures : listUnread ? (
    <ReadFailed kind={rows.length ? 'block' : 'page'} message={t('friendRequests.unread')} onRetry={() => Promise.all([refreshRequests(), refreshGroupJoinRequests()])} />
  ) : null
  // Rows take the card's full width (the modal already caps it). The open drawer may float over a row's actions; that
  // row's actions are in the drawer's footer too.
  const body = <>
    {failures}
    {rows.length > 0 ? <div className="!mt-4 flex flex-col" data-testid="new-requests-list">
      {rows.map((row) => <Fragment key={row.key}>{row.node}</Fragment>)}
    </div> : null}
    {rows.length === 0 && requestsStatus === 'loading' ? (
      <AwaitingNetwork><div aria-busy="true" data-testid="new-requests-pending" className="!mt-4 flex max-w-[560px] flex-col gap-4">
        {['w-[38%]', 'w-[30%]', 'w-[44%]'].map((width) => (
          <div key={width} className="flex items-center gap-3">
            <div className="size-[var(--avatar-sm)] shrink-0 rounded-full bg-[var(--muted)]" />
            <div className="flex flex-1 flex-col gap-2"><div className={`h-2.5 rounded-full bg-[var(--muted)] ${width}`} /><div className="h-2 w-1/5 rounded-full bg-[var(--muted)]" /></div>
          </div>
        ))}
      </div></AwaitingNetwork>
    ) : null}
    {rows.length === 0 && requestsStatus === 'ready' && !(phone && listUnread) ? (
      <div className="grid min-h-[60%] place-items-center">
        <PaneEmptyState art={<Illustration name="no-requests" />} caption={t('requestsPane.empty')} hint={t('requestsPane.emptyHint')} />
      </div>
    ) : null}
  </>

  // "None" only once both lists have been read: an unread list may hold some.
  const allRead = requestsStatus === 'ready' && !groupJoinRequestsError
  const subtitle = pending > 0 ? t('requestsPane.pending', { count: pending }) : allRead ? t('requestsPane.nonePending') : undefined

  // 桌面:与分组页同一副版式(ContactsPageFrame:页头 + 计数、右边抽屉)。请求要逐条处理:单列,行尾直接同意 / 拒绝,
  // 点行在抽屉里看详情。手机整页:同一张列表,页头带返回。
  if (!phone) {
    return (
      <ContactsPageFrame testId="new-requests" title={t('friendRequests.title')} subtitle={subtitle}>
        {body}
      </ContactsPageFrame>
    )
  }
  return (
    <div data-testid="new-requests" className="flex h-full flex-1 flex-col overflow-hidden bg-[var(--bg)]">
      <ContactsPanelHeader title={t('friendRequests.title')} onBack={onBack} />
      <div className="nfp-reqbody flex-1 overflow-y-auto px-2 py-0.5">{body}</div>
    </div>
  )
}
