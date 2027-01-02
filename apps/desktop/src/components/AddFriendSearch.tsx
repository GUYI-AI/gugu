import { SearchGlyph } from '@renderer/lib/ui/search-glyph'
import { useContactVisibility } from '@/lib/messages/conversationPeer'
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { useContactsStore } from '../store/contactsContext'
import { useAuth } from '../store/auth'
import { userSearch } from '../lib/contactsReplicas'
import { useReplica, useReplicaFetching, refreshFailure, retryOf } from '../lib/replica'
import { createContactQrPayload, createGuguQrUrl, parseGuguQrPayload } from '@gugu/core/shared/qrPayload'
import { resolveQrScanRoute } from '../lib/qrScanRoute'
import { openLinkTarget, OpenSuperseded } from '../lib/guguLinks'
import { chatService } from '../lib/chat'
import { edition } from '@gugu/edition/renderer'
import { notify } from '../lib/notices'
import { isPeerRefusal, resourceLimitMessage } from '@gugu/core/cloud/resourceLimit'
import { atCapacity, useLimitUsage } from '@/lib/usage/useLimitItems'
import { messageForUser } from '../lib/userFacingError'
import type { ContactUser } from '@gugu/core/shared/types/contacts'
import { useDebounce } from '@renderer/lib/hooks/useDebounce'
import { friendIds } from '../lib/contactsReplicas'
import { useReadShownProfiles } from '../hooks/useReadShownProfiles'
import { useContactAliases } from '../hooks/useContactAliases'
import { shownAs } from '../lib/contactDisplayName'
import { Avatar } from './Avatar'
import { Button } from './ui/Button'
import { Chip } from './ui/Chip'
import { Field } from './ui/Field'
import { Illustration } from './ui/Illustration'
import { ListRowContent } from './ui/ListRow'
import { PaneEmptyState } from './ui/PaneEmptyState'
import { SectionLabel } from './ui/SectionLabel'
import { CopyValue } from './CopyValue'
import { useTranslation } from 'react-i18next'
import { ContactsPanelHeader } from './contacts/ContactsPageFrame'
import { JoinGroupById } from './contacts/JoinGroupById'
import { SearchField } from './ui/SearchField'
import { useBackLayer } from './ui/sheetStack'
import { InviteFriendsPreview, PersonalSharePreview } from './referralPreview/ReferralPreview'
import { Check, QrCode } from '@/lib/icons'
import { cn } from '@/lib/cn'
import { isImeComposing } from '@/lib/ime'
import { AwaitingNetwork } from '@/components/connection/LinkDown'
import { ReadFailed } from '@/components/ui/ReadFailed'

// @@@add-friend-unify (#加人链路统一) AddFriendSearch 是「搜索用户 → 发好友申请」的唯一实现，
// 同时被 ContactsPanel 的「添加联系人」路由（面板态，showHeader）与 ChatListPanel 的「+ 添加联系人」
// 弹窗（modal 壳，showHeader=false）复用。服务层与组件层都只有一条链路。

const captionClass = 'text-[length:var(--font-caption)] leading-[var(--lh-body)] text-[var(--text-secondary)]'

// @@@typeahead 边打边搜(owner 11-22:要节制、做优化,参考 Telegram / QQ / GitHub)。参数与出处写在 PR 里:
//   · 停顿 300 ms 才发(GitHub <auto-complete>、Telegram Web K 都是 300);Enter 立即发,不等。
//   · 最少字数:含汉字 1 个即可(一个字就是一个有意义的名字),其余 2 个(1 个拉丁字母只会捞出一屏噪声)。
//   · 输入法拼写(composition)期间不发、Enter 不提交;拼写结束(compositionend)那一刻才算一次输入。
//   · 旧请求:userSearch 按查询串各占一格(replica 键),晚到的旧答案只落进自己那一格,永远画不到当前框上 ——
//     不用自己记序号,也不用 AbortController。同一串再搜直接命中那一格的缓存。
//   · 加载态:请求超过 200 ms 才出骨架行(快的回答不闪);换词时上一批结果留在原地变淡(自己留着上一次的答案,❌ replica keepPrevious,原因见下)。
const DEBOUNCE_MS = 300
const PENDING_SHOW_MS = 200
const HAN = /\p{Script=Han}/u
const searchable = (text: string) => text.length >= (HAN.test(text) ? 1 : 2)

type Submission = { text: string; query: string }

/** What a box asks for: nothing below the minimum; a pasted contact QR is looked up by its 咕咕号. */
function submissionOf(typed: string): Submission | null {
  const text = typed.trim()
  if (!searchable(text)) return null
  // @@@contact-qr-import (#537) - 粘贴一张联系人 QR 的文本时，解析出对方咕咕号再搜，让「加我」QR 不用扫码也能加。
  const qr = parseGuguQrPayload(text)
  return { text, query: qr?.kind === 'contact' ? String(qr.gugu_number) : text }
}

const messageOf = (error: unknown) => String((error as Error)?.message ?? error)

/** The name with the searched text in bold (the RPC matches a substring of the name). */
function Highlighted({ name, text }: { name: string; text: string }) {
  const at = name.toLowerCase().indexOf(text.toLowerCase())
  if (!text || at < 0) return <>{name}</>
  return <>{name.slice(0, at)}<b className="font-semibold">{name.slice(at, at + text.length)}</b>{name.slice(at + text.length)}</>
}

function SkeletonRows() {
  const rows = [['opacity-100', 'w-[38%]'], ['opacity-75', 'w-[30%]'], ['opacity-50', 'w-[44%]']]
  return (
    <div aria-busy="true" data-testid="friend-search-pending" className="mt-3 flex flex-col">
      {rows.map(([fade, width]) => (
        <div key={width} className={cn('flex items-center gap-3 px-2 py-2', fade)}>
          <div className="gg-avatar-shape size-[var(--avatar-sm)] shrink-0 bg-[var(--muted)]" />
          <div className="flex flex-1 flex-col gap-2">
            <div className={cn('h-2.5 rounded-full bg-[var(--muted)]', width)} />
            <div className="h-2 w-1/5 rounded-full bg-[var(--muted)]" />
          </div>
        </div>
      ))}
    </div>
  )
}

/** `colleague`: in the organization directory, so no request is needed. `unread`: the directory is not read yet, so
 * no request can be offered (useFriendRequest). */
type Status = 'colleague' | 'friend' | 'sent' | 'unread' | null

const FRIENDS = ['friends']

/** My own refusal while sending applies across searches, even after cancelling the note.
 * A fresh usage reading (including after removing a friend) supersedes it. */
function useSearchCapacity(enabled: boolean) {
  const usage = useLimitUsage(enabled ? FRIENDS : null)
  const item = usage?.items.find(row => row.key === 'friends')
  const [denial, setDenial] = useState<{ message: string; evaluatedAt?: string } | null>(null)
  const refusal = !usage || usage.evaluated_at === denial?.evaluatedAt ? denial?.message : null
  const full = atCapacity(item) || !!refusal
  return {
    full,
    capacityLine: refusal ?? (full || item?.warning ? item?.message : null),
    refuse: (message: string) => setDenial({ message, evaluatedAt: usage?.evaluated_at }),
  }
}

// ── Search result row ─────────────────────────────────────────────────────────
// 按下「添加」不再弹附言 Dialog:附言在这一行里展开(少一层窗),发出后这一行留在原地,按钮变成「✓ 已发送」。
// 同事本来就免好友:标「同事」,按钮是「发消息」,不走申请。

function ResultAction({ status, active, open, full, onMessage, onOpen }: {
  status: Status
  active: boolean
  open: boolean
  full: boolean
  onMessage: () => void
  onOpen: () => void
}) {
  const { t } = useTranslation('contacts')
  const variant = active ? 'primary' : 'secondary'
  if (status === 'colleague') {
    return <Button variant={variant} size="sm" data-testid="friend-search-message" onClick={onMessage}>{t('common.sendMessage')}</Button>
  }
  if (status === 'friend') return <span className={captionClass}>{t('friendSearch.alreadyFriend')}</span>
  if (status === 'sent') {
    return <span data-testid="friend-search-sent" className="inline-flex items-center gap-1 whitespace-nowrap text-[length:var(--font-body)] text-[var(--text-secondary)]"><Check size={14} aria-hidden />{t('friendSearch.requestSent')}</span>
  }
  if (open || status === 'unread') return null
  return <Button variant={variant} size="sm" data-testid="friend-search-add" disabled={full} onClick={onOpen}>{t('friendSearch.add')}</Button>
}

function ResultRow({
  user, text, status, active, open, note, sending, error, full, refused,
  onPick, onOpen, onMessage, onNote, onCancel, onSend, onAgain,
}: {
  user: ContactUser
  text: string
  status: Status
  full: boolean
  /** Why this person cannot be added, when the reason is theirs. */
  refused?: string
  active: boolean
  open: boolean
  note: string
  sending: boolean
  error: string | null
  onPick: () => void
  onOpen: () => void
  onMessage: () => void
  onNote: (note: string) => void
  onCancel: () => void
  onSend: () => void
  onAgain: () => void
}) {
  const { t } = useTranslation('contacts')
  return (
    <div data-testid="friend-search-result" data-user-id={user.id} className={cn('rounded-[var(--radius-surface)]', open && 'shadow-[inset_0_0_0_1px_var(--border-color)] pb-3')}>
      <div className="gg-list-row gg-row" data-static="" data-selected={active && !open ? '' : undefined} onMouseEnter={onPick}>
        <ListRowContent
          leading={<Avatar name={user.display_name} avatarUrl={user.avatar} seed={user.id} size="sm" />}
          title={<Highlighted name={user.display_name} text={text} />}
          accessory={status === 'colleague' ? <Chip appearance="filled" className="shrink-0" data-organization-tag="">{t('friendSearch.colleague')}</Chip> : undefined}
          subtitle={user.gugu_number == null ? t('friendSearch.guguNumberUnassigned') : t('friendSearch.guguNumberValue', { number: user.gugu_number })}
        />
        <ResultAction status={status} active={active} open={open} full={full} onMessage={onMessage} onOpen={onOpen} />
      </div>
      {open ? (
        <div data-testid="friend-request-note" className="ml-14 mr-3 mt-1 flex flex-col gap-2">
          <Field.Textarea
            rows={2}
            value={note}
            autoFocus
            maxLength={200}
            disabled={sending}
            aria-label={t('friendSearch.requestTitle')}
            placeholder={t('friendSearch.notePlaceholder')}
            onChange={(event) => onNote(event.target.value)}
            onKeyDown={(event) => {
              if (isImeComposing(event)) return
              if (event.key === 'Escape') { event.preventDefault(); onCancel() }
              else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); onSend() }
            }}
          />
          {error && !full ? <div role="alert" data-testid="friend-request-failed" className="text-[length:var(--font-caption)] text-[var(--danger-fg)]">{t('friendSearch.sendFailed', { detail: error })}</div> : null}
          <div className="flex items-center justify-between gap-3">
            <span className={captionClass}>{t('friendSearch.noteHint')}</span>
            <span className="flex gap-2">
              <Button variant="ghost" size="sm" disabled={sending} onClick={onCancel}>{t('common.cancel')}</Button>
              <Button variant="primary" size="sm" disabled={sending || full} data-testid="friend-request-send" onClick={onSend}>
                {sending ? t('friendSearch.sending') : error && !full ? t('common.retry') : t('friendSearch.send')}
              </Button>
            </span>
          </div>
        </div>
      ) : null}
      {refused ? <div role="alert" data-testid="friend-request-refused" className={cn(captionClass, 'pb-1 pl-14')}>{refused}</div> : null}
      {status === 'sent' ? (
        <div className={cn(captionClass, 'flex flex-wrap items-center gap-x-3 pb-1 pl-14')}>
          {t('friendSearch.sentHint', { name: user.display_name })}
          <Button variant="ghost" size="sm" data-testid="friend-search-again" onClick={onAgain}>{t('friendSearch.searchAnother')}</Button>
        </div>
      ) : null}
    </div>
  )
}

// ── AddFriendSearch (exported) ────────────────────────────────────────────────

// showHeader: 面板态渲染「添加联系人」头部（+ 移动端 onBack chevron）；弹窗态由 modal 自带头部 → 传 false。
// autoFocus: 挂载即聚焦搜索框（弹窗/点「添加联系人」入口都希望立刻能打字）。
// seed: 扫码得到的咕咕号 → 自动填入并搜索。
// onBack: 离开这一页（面板态的返回 / 弹窗的关闭）。发出申请后**不再**自动离开:结果留在原地给人看见。
export function AddFriendSearch({
  seed,
  autoFocus,
  showHeader,
  phoneDirectory = false,
  onBack,
  mode = 'contact',
}: {
  seed?: { query: string; token: number } | null
  autoFocus?: boolean
  showHeader?: boolean
  phoneDirectory?: boolean
  onBack?: () => void
  // 「加人」与「加群」共用这一页,但**选哪一档发生在右上角那个加人按钮的菜单里**,
  // ❌ 页内不再放第二个开关(owner:「为什么不用这个按钮变多功能按钮」)。
  mode?: 'contact' | 'group'
}) {
  const { t: common } = useTranslation('common')
  const { t } = useTranslation('contacts')
  useBackLayer(showHeader ? onBack : undefined) // 面板态(手机整页):安卓返回键 = 左上返回
  const { sentRequests, sendRequest } = useContactsStore()
  const aliases = useContactAliases()
  const friends = useReplica(friendIds, [])
  const { user: me } = useAuth()
  const input = useRef<HTMLInputElement>(null)

  const [query, setQuery] = useState('')
  // 拼写中的输入不算数:只有拼写结束后的文字才进防抖。
  const [composing, setComposing] = useState(false)
  const [settled, setSettled] = useState('')
  const typed = useDebounce(settled, DEBOUNCE_MS)
  const [submitted, setSubmitted] = useState<Submission | null>(null)
  const found = useReplica(userSearch, submitted ? [submitted.query] : null)
  const fetching = useReplicaFetching(userSearch, submitted ? [submitted.query] : null)
  // 这一次搜的答案;没到之前,上一次的答案(标着它自己的查询串)留在原地变淡。❌ replica 的 keepPrevious:
  // 它把上一串的值当成这一串的占位,断网时请求暂停、占位一直挂着,上一次「没找到」就成了这一次的「没找到」。
  // ❌ 「添加」 on a friend: an answer is drawn once it is known who already is one (or that this could not be read).
  const answer = submitted && found.state === 'value' && friends.state !== 'unknown' ? found.value : null
  const [last, setLast] = useState<{ query: string; users: ContactUser[] } | null>(null)
  if (answer && submitted && last?.users !== answer) setLast({ query: submitted.query, users: answer })
  const previous = !answer && submitted && last && last.query !== submitted.query && last.users.length > 0 ? last.users : null
  const unanswered = !!submitted && !answer && found.state !== 'error'
  const slow = useDebounce(unanswered, PENDING_SHOW_MS) && unanswered
  const [active, setActive] = useState(0)

  const [openId, setOpenId] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState<string | null>(null)
  const [showQr, setShowQr] = useState(false)

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (!joinPasted(typed)) setSubmitted(submissionOf(typed)) }, [typed])

  // @@@scan-seed (#537-A) - 扫码得到的咕咕号路由到这里：填入搜索框并立即提交这次搜索，命中的人带「添加」按钮。
  useEffect(() => {
    if (!seed) return
    setQuery(seed.query)
    setSettled(seed.query)
    setSubmitted(submissionOf(seed.query))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seed?.token])

  const sentIds = new Set(sentRequests.map((r) => r.receiver_id))
  const mine = friends.state === 'value' ? new Set(friends.value) : null
  const directory = edition.directory.useMembers()
  const colleagues = new Set(directory.people.map(person => person.id))
  const directoryUnread = !!directory.section && directory.section.count === undefined
  const statusOf = (u: ContactUser): Status => colleagues.has(u.id) ? 'colleague'
    : mine?.has(u.id) ? 'friend' : sentIds.has(u.id) ? 'sent' : directoryUnread ? 'unread' : null
  const visible = useContactVisibility()
  const results = (answer ?? previous ?? []).filter(person => visible(person.id))
  const { full, capacityLine, refuse } = useSearchCapacity(mode === 'contact')
  // A refusal about the other person holds for the search it was met in: asked again, they may have room.
  const [refused, setRefused] = useState<{ search: Submission | null; rows: Record<string, string> }>({ search: null, rows: {} })
  const refusedRows = refused.search === submitted ? refused.rows : {}
  const blocked = (u: ContactUser) => !!refusedRows[u.id] || (full && u.type === 'human')
  const current = Math.min(active, Math.max(0, results.length - 1))
  // 框里的字和画着的结果对得上,Enter 才是「加这一行」;否则 Enter 是「现在就搜」。
  const showingTyped = !!answer && !fetching && submitted!.text === query.trim()

  const clearSearch = () => {
    setQuery(''); setSettled(''); setSubmitted(null); setOpenId(null); setActive(0)
    input.current?.focus()
  }
  // A pasted group invite is no one to search for: it opens the group's join confirm, as a scan or a click on it does.
  const joinPasted = (text: string) => {
    const route = resolveQrScanRoute(text.trim())
    if (route?.nav !== 'group_join') return false
    clearSearch()
    onBack?.()
    void openLinkTarget({ kind: 'share', route }).catch((error: unknown) => notify({ tier: 'error', title: messageForUser(error) }))
    return true
  }
  const change = (value: string) => {
    setQuery(value)
    if (!composing) setSettled(value)
    if (!value.trim()) { setSubmitted(null); setOpenId(null) }
    setActive(0)
  }
  const searchNow = () => {
    if (joinPasted(query)) return
    const next = submissionOf(query)
    if (next && next.query === submitted?.query) void userSearch.refresh(next.query)
    setSettled(query)
    setSubmitted(next)
  }
  const opening = useRef(false)
  async function openMessage(target: ContactUser) {
    if (opening.current) return
    opening.current = true
    try {
      const chatId = await chatService.getOrCreateDM(me!.id, target.id)
      onBack?.()
      await openLinkTarget({ kind: 'chat', chatId })
    } catch (error) {
      if (!(error instanceof OpenSuperseded)) notify({ tier: 'error', title: messageForUser(error) })
    } finally { opening.current = false }
  }
  const openNote = (u: ContactUser) => {
    if (statusOf(u) === 'colleague') { void openMessage(u); return }
    if (statusOf(u) || blocked(u)) return
    setOpenId(u.id); setNote(''); setSendError(null)
  }
  const closeNote = () => {
    if (sending) return
    setOpenId(null); setSendError(null)
    input.current?.focus()
  }
  async function submitRequest(target: ContactUser) {
    if (sending || blocked(target)) return
    setSending(true)
    setSendError(null)
    try {
      await sendRequest(target.id, note)
      setOpenId(null)
      setNote('')
    } catch (err) {
      // @@@1505 反 fake success：发送失败（网络 / 重复申请约束等）就地说清，附言保留，按钮变「重试」。
      const refusal = resourceLimitMessage(err)
      if (refusal && isPeerRefusal(refusal)) {
        setRefused(held => ({ search: submitted, rows: { ...(held.search === submitted ? held.rows : {}), [target.id]: refusal } }))
        setOpenId(null)
      } else if (refusal && target.type === 'human') refuse(refusal)
      else setSendError(refusal ?? messageOf(err))
    } finally {
      setSending(false)
    }
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (composing || isImeComposing(event)) return
    if (event.key === 'Escape' && query) { event.preventDefault(); clearSearch(); return }
    if (event.key === 'Enter') {
      event.preventDefault()
      if (showingTyped && results[current]) openNote(results[current]!)
      else searchNow()
      return
    }
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && results.length > 0) {
      event.preventDefault()
      setActive(Math.max(0, Math.min(results.length - 1, current + (event.key === 'ArrowDown' ? 1 : -1))))
    }
  }

  const rowFor = (u: ContactUser) => (
    <ResultRow
      key={u.id}
      user={u}
      text={submitted?.text ?? ''}
      status={statusOf(u)}
      full={blocked(u)}
      refused={refusedRows[u.id]}
      active={results[current]?.id === u.id}
      open={openId === u.id}
      note={note}
      sending={sending}
      error={openId === u.id ? sendError : null}
      onPick={() => setActive(results.indexOf(u))}
      onOpen={() => openNote(u)}
      onMessage={() => void openMessage(u)}
      onNote={setNote}
      onCancel={closeNote}
      onSend={() => void submitRequest(u)}
      onAgain={clearSearch}
    />
  )

  const myQr = me?.gugu_number != null && me.gugu_number > 0 ? createGuguQrUrl(createContactQrPayload(me.gugu_number)) : null
  const waiting = sentRequests.filter((request) => request.receiver)
  const waitingName = (request: typeof waiting[number]) => shownAs(request.receiver!.display_name, aliases[request.receiver_id])
  useReadShownProfiles(waiting.map((request) => request.receiver_id))
  const failure = submitted ? refreshFailure(found) : null

  const myAccountActions = myQr ? <>
    <span className={cn(captionClass, 'inline-flex items-center gap-2', phoneDirectory && 'gg-phone-add-contact-id gg-phone-add-contact-account-action')} data-testid="friend-search-my-id">
      <span>{t('friendSearch.myGuguId')}</span><CopyValue value={String(me!.gugu_number)} message={t('common.copiedGuguNumber')} feedback="inline" />
    </span>
    <Button variant="ghost" size="sm" className={phoneDirectory ? "gg-phone-add-contact-account-action" : undefined} data-testid="friend-search-my-qr" onClick={() => setShowQr(true)}><QrCode size={15} aria-hidden />{t('friendSearch.showMyQr')}</Button>
  </> : undefined

  let body: ReactNode
  if (!submitted) {
    body = (
      <div className="flex flex-col">
        {!phoneDirectory && <div className="mt-10">
          <PaneEmptyState
            art={<Illustration name="add-contact" />}
            caption={t('friendSearch.emptyTitle')}
            hint={t('friendSearch.emptyHint')}
            action={myAccountActions}
          />
        </div>}
        {phoneDirectory && myAccountActions ? <div className="gg-phone-add-contact-account">{myAccountActions}</div> : null}
        {waiting.length > 0 ? (
          <section className={cn('mt-8', phoneDirectory && 'gg-phone-add-contact-rows')} data-testid="friend-search-waiting">
            <SectionLabel>{t('friendSearch.waitingForReply', { count: waiting.length })}</SectionLabel>
            {waiting.map((request) => (
              <div key={request.id} className="gg-list-row gg-row" data-static="">
                <ListRowContent
                  leading={<Avatar name={waitingName(request)} avatarUrl={request.receiver!.avatar} seed={request.receiver_id} size="sm" isAgent={request.receiver!.type === 'agent'} />}
                  title={waitingName(request)}
                  subtitle={request.message || t('friendSearch.requestSent')}
                />
              </div>
            ))}
          </section>
        ) : null}
      </div>
    )
  } else if (failure) {
    body = (
      <ReadFailed kind="block" data-testid="friend-search-failed" className="mt-4" message={t('friendSearch.searchFailed', { detail: messageForUser(failure) })} onRetry={retryOf(found)} />
    )
  } else if (!answer && !previous) {
    body = slow ? <AwaitingNetwork><SkeletonRows /></AwaitingNetwork> : null
  } else if (answer && results.length === 0) {
    body = (
      <div className="mt-10" data-testid="friend-search-empty">
        <PaneEmptyState
          art={<Illustration name="no-match" />}
          caption={t('friendSearch.noResultsFor', { query: submitted.text })}
          hint={t('friendSearch.noResultsHint')}
          action={submitted.text === query.trim() ? <InviteFriendsPreview /> : undefined}
        />
      </div>
    )
  } else {
    body = (
      <div className={cn('flex flex-col transition-opacity duration-[var(--dur-fast)]', phoneDirectory && 'gg-phone-add-contact-rows', (!answer || fetching) && 'opacity-60')}>
        {results.length > 0 ? <><SectionLabel className="!mt-3">{t('sectionPane.counted', { label: t('panel.contactSectionTitle'), count: results.length })}</SectionLabel>{results.map(rowFor)}</> : null}
        {directory.notice}
      </div>
    )
  }

  return (
    <div className="flex h-full flex-1 flex-col overflow-hidden bg-[var(--bg)]">
      {showHeader && <ContactsPanelHeader title={mode === 'group' ? t('joinGroup.title') : phoneDirectory ? common('menu.search') : t('panel.addContact')} onBack={onBack} />}

      {mode === 'group' ? <JoinGroupById headless={!showHeader} /> : (
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <div className={cn('mx-auto flex w-full max-w-[560px] flex-col px-4 pb-6', !showHeader && 'pt-3')}>
          <SearchField
            icon={phoneDirectory ? <SearchGlyph /> : undefined}
            ref={input}
            value={query}
            onChange={(event) => change(event.target.value)}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={(event) => { setComposing(false); setSettled(event.currentTarget.value) }}
            onKeyDown={onKeyDown}
            placeholder={t('friendSearch.searchPlaceholder')}
            autoFocus={autoFocus}
            clearLabel={t('friendSearch.clearSearch')}
            onClear={clearSearch}
          />
          {capacityLine && <div role="status" data-testid="friend-capacity"
            className={cn('px-2 pt-2 leading-[var(--lh-body)]', full
              ? 'text-[length:var(--font-body)] text-[var(--fg)]' : captionClass)}>{capacityLine}</div>}
          {body}
        </div>
      </div>
      )}

      {showQr && myQr ? (
        <PersonalSharePreview title={me!.nickname} subtitle={t('friendSearch.qrSubtitle')} qrValue={myQr} onClose={() => setShowQr(false)} />
      ) : null}
    </div>
  )
}
