import { ContactsPageFrame, ContactsPanelHeader } from './contacts/ContactsPageFrame'
import { Illustration } from './ui/Illustration'
import { PaneEmptyState } from './ui/PaneEmptyState'
import { messageForUser } from '../lib/userFacingError'
import { RequestItemRow } from './requests/RequestItemRow'
import { useContactsStore } from '../store/contactsContext'
import type { ContactGroupChat } from '@gugu/core/shared/types/contacts'
import { useTranslation } from 'react-i18next'
import { newestFirst } from '../lib/requestHistory'
import { useBackLayer } from './ui/sheetStack'
import { AwaitingNetwork } from '@/components/connection/LinkDown'
import { ReadFailed } from '@/components/ui/ReadFailed'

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
  const { requests: items, requestFailures, requestsStatus, refreshRequests } = useContactsStore()
  const phone = Boolean(onBack)
  const pending = items.filter((item) => item.pending).length
  const rows = [...items].sort((a, b) => newestFirst({ created_at: a.createdAt }, { created_at: b.createdAt }))

  const listUnread = requestFailures.length > 0
  // Desktop says which read failed; a phone says it once and reads them all again.
  const failures = !phone ? requestFailures.map((failure) => (
    <ReadFailed key={failure.source} kind="block" className="mt-4" message={messageForUser(failure.error)} onRetry={() => void failure.retry()} />
  )) : listUnread ? (
    <ReadFailed kind={rows.length ? 'block' : 'page'} message={t('friendRequests.unread')} onRetry={refreshRequests} />
  ) : null
  // Rows take the card's full width (the modal already caps it). The open drawer may float over a row's actions; that
  // row's actions are in the drawer's footer too.
  const body = <>
    {failures}
    {rows.length > 0 ? <div className="!mt-4 flex flex-col" data-testid="new-requests-list">
      {rows.map((item) => <RequestItemRow key={item.key} item={item} phone={phone} onOpenGroupChat={onOpenGroupChat} />)}
    </div> : null}
    {rows.length === 0 && requestsStatus === 'loading' ? (
      <AwaitingNetwork><div aria-busy="true" data-testid="new-requests-pending" className="!mt-4 flex max-w-[560px] flex-col gap-4">
        {['w-[38%]', 'w-[30%]', 'w-[44%]'].map((width) => (
          <div key={width} className="flex items-center gap-3">
            <div className="gg-avatar-shape size-[var(--avatar-sm)] shrink-0 bg-[var(--muted)]" />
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

  // "None" only once every list has been read: an unread list may hold some.
  const allRead = requestsStatus === 'ready' && !listUnread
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
