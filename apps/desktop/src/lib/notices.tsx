import { useEffect, type ReactNode } from 'react'
import { toast as sonner } from 'sonner'
import { onRateLimited } from '@gugu/core/shared/backendFetch'
import { i18n } from '@/i18n/runtime'
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator'
import { TOAST_DWELL_MS, type ToastTier } from './messages/toastTiers'
import { rendererLogger } from './log'
import { requestToasterId } from '@renderer/app/aux-layers'
import { addEntry, entryOf, subscribeEntries } from './notification-center'
import { replicaAccount } from './replica'

const noticeLog = rendererLogger('notice')

/**
 * 唯一提示出口(#137)。NoticeHost 画提示并统一给关闭钮，调用方用同一个 key 更新原条或切换位置。
 * 转瞬提示默认在输入区上方，也可放右下角。`duration: Infinity` 留在原位，等用户处理。
 * 常驻提示在窗控下方、弹窗之下（--z-notice）翻阅。「以后再说」和 ✕ 都让它离开卡片叠，并在铃铛（lib/notification-center）里记一条；
 * 铃铛里没有「清除」:常驻提示不回调 onDismiss,关过的会不会再出来由这张卡自己记下的状态决定。
 * NoticeHost 独自负责位置与层级，见 noticeOutlets.test.ts。
 */
/**
 * A notice's words. A function is read each time the notice is drawn: a notice that stays up (`ongoing`) and is sent from
 * outside React passes one, so a language switch redraws it in the new language. A string is the words of the moment it
 * was sent — right for a transient toast, and for a caller that re-sends on every render (`useNotice`).
 */
export type NoticeText = string | (() => string)
export function noticeText<T extends ReactNode>(text: T | (() => string)): T | string {
  return typeof text === 'function' ? (text as () => string)() : text
}

export interface NoticeAction {
  label: NoticeText
  onClick: () => void
  /** Already pressed, or not possible yet: drawn, not pressable. */
  busy?: boolean
  /** Pressed only on the card, where the person reads what it does (a restart): its bell row puts the card back instead. */
  onCard?: boolean
  testId?: string
}

interface NoticeBase {
  /** 同 key = 同一条,原地更新。不给 = 一次性的新提示。 */
  key?: string
  title?: NoticeText
  description?: ReactNode | (() => string)
  /**
   * 档位与会话页、主 app 同一套(#4891)。没给 = 旧行为一字不变(见下面 `variant`),
   * ❌ 把没迁的调用一次性改成 info 样式 + 3s 停留,是一次没人审过的外观变更。
   */
  tier?: ToastTier
  /** @deprecated 用 `tier`。留着是为了不把 80 多处调用堵在一个 PR 里,迁完即删。 */
  variant?: 'default' | 'destructive'
  /** A standing notice's line in the bell, when it is not Gugu's own: whose it is and what happened (its title otherwise). */
  bell?: { name: string; what: string }
  /** What this standing notice is about, when its title does not tell two matters apart (a machine's name). A card the
   *  person closed comes back for another matter, after a restart too; never for the same one in other words, nor for work under way (`waiting`). */
  matter?: string
  /** This decision is already visible at its point of use. Keep it available from the notification list. */
  shownInline?: boolean
  /** 在等:图标是产品里唯一的那个加载态(loading-state spec),❌ 另画 spinner。 */
  waiting?: boolean
  action?: NoticeAction
  /** A standing notice's quieter button in place of 「以后再说」: the way back out of a question the card is asking. */
  cancel?: Omit<NoticeAction, 'busy' | 'onCard'>
  /** The card's own test id (and the state it is in), for a card whose words are all in its title. */
  testId?: string
  phase?: string
  /** The web page the action leads to: the card's bell row still opens it once the card is gone (after a restart). */
  link?: string
  icon?: ReactNode
  /** 转瞬的:带一次性动作(撤销)的要留够点它的时间;不给就是档位的停留。 */
  duration?: number
  position?: 'bottom-right'
  /** The visible notice expired; callers may release state scoped to that notice. */
  onAutoClose?: () => void
  /**
   * Transient only. The pointer is on (or pressed on) the toast strip this notice is in — the same condition under which
   * the strip pauses every toast's own timer. A caller that runs a clock alongside the notice (an undo window) pauses with
   * it, so the two cannot drift apart. Reported by the host; called with `true` at once if the strip is already hovered.
   */
  onHoverChange?: (hovering: boolean) => void
}
export type Notice = NoticeBase & (
  | {
    /** 这件事还没完、要你做个决定:进右上角那一叠卡(收起后在铃铛里),不按停留消失。关掉它只算读过:没有 onDismiss。 */
    ongoing: true
    onDismiss?: never
  }
  | {
    ongoing?: false
    /**
     * 用户亲手关掉了这一条转瞬提示(关闭钮 / 滑走)。`dismissNotice` 收的、同 key 换内容 / 换位置的都**不**算 ——
     * sonner 对程序收的那条也会回调,而且晚一帧:那时同 key 可能已经是新的一条,调用方按 key 记的状态分不出是哪一条。
     */
    onDismiss?: () => void
  }
)
/** A notice without its key (the caller's key holds it): kept apart per kind, so `ongoing` still rules out `onDismiss`. */
export type NoticeSpec = Notice extends infer N ? N extends unknown ? Omit<N, 'key'> : never : never
/** A transient notice without its key (the only kind that may take `onDismiss`). */
export type TransientNoticeSpec = Extract<NoticeSpec, { ongoing?: false }>

/**
 * key → 它此刻在 sonner 里的 id。一条提示结束了(被收、被关、到点消失)这个 id 就作废,同 key 再发是新的一条,
 * 用新的 id;还活着的同 key 提示照旧原地更新(同一个 id)。
 */
const liveIds = new Map<string, string>()
/** `dismissNotice` 收掉的 id:sonner 收完照样回调 onDismiss,那不是用户关的。 */
const dismissedByApp = new Set<string>()
let idSeq = 0

const SONNER_BY_TIER = {
  success: sonner.success,
  error: sonner.error,
  warning: sonner.warning,
  info: sonner.info,
} as const

// @@@one-rate-notice A refused request (`@@@backend-fetch`) is said here, once. The caller it was refused to reports its
// own failure right after: the same event, so a plain failure toast arriving then is not put up. One with a button or a
// callback is still shown, since its caller waits on it.
const REFUSAL_KEY = 'rate-limited'
const REFUSAL_REPORT_MS = 2_000
let refusedAt = -Infinity
onRateLimited((seconds) => {
  refusedAt = Date.now()
  notify({ key: REFUSAL_KEY, tier: 'warning', title: () => i18n.t('common:toast.rateLimited', { seconds }) })
})

function reportsTheRefusal(notice: Notice): boolean {
  return !notice.ongoing && (notice.tier === 'error' || notice.variant === 'destructive')
    && !notice.action && !notice.onDismiss && !notice.onAutoClose && Date.now() - refusedAt < REFUSAL_REPORT_MS
}

export function notify(notice: Notice): string | number {
  const { key } = notice
  if (reportsTheRefusal(notice)) {
    noticeLog.info('failure already said as a rate refusal', { key, title: noticeText(notice.title) })
    return liveIds.get(REFUSAL_KEY) ?? REFUSAL_KEY
  }
  if (notice.ongoing) {
    if (key !== undefined) dismissToast(key)
    return showPersistent(notice)
  }
  if (key !== undefined) takeBack(key)
  return showToast(notice)
}

function finishToast(key: string | undefined, id: string | undefined, callback: (() => void) | undefined, dismissed = false): void {
  if (id !== undefined) {
    settleClosing(id)
    if (dismissed && dismissedByApp.delete(id)) return
    if (key !== undefined && liveIds.get(key) === id) liveIds.delete(key)
    hoverListeners.delete(id)
  }
  callback?.()
}

function toastRoute(key: string | undefined, listener: Notice['onHoverChange']) {
  const liveId = key === undefined ? undefined : liveIds.get(key)
  // Keyless notices still need an id when a hover listener must be tracked.
  const id = liveId ?? (key !== undefined || listener ? `${key ?? 'hover'}#${++idSeq}` : undefined)
  const live = liveId !== undefined
  if (key !== undefined && id !== undefined) liveIds.set(key, id)
  const toasterId = live ? hoverListeners.get(liveId)?.toasterId : requestToasterId()
  if (id !== undefined) {
    if (listener) {
      hoverListeners.set(id, { toasterId, listener })
      if (hoveredStrips.has(toasterId)) listener(true)
    } else hoverListeners.delete(id)
  }
  return { id, live, toasterId }
}

function showToast(notice: Notice): string | number {
  const { key, tier, variant, waiting, action, icon, duration, position, onDismiss, onAutoClose, onHoverChange } = notice
  const title = noticeText(notice.title)
  const description = noticeText(notice.description)
  // 转瞬的确认(成功 / 提示、没有动作)点击穿透,别挡住下面的按钮一个停留周期;只有它的关闭钮接点击(notice-host.css)。
  const passthrough = !action && (tier === 'success' || tier === 'info')
  // 每个字段都显式给(没有就是 undefined):sonner 更新同 id 的提示时是 `{...旧的, ...新的}`,省略的字段会沿用上一次。
  const { id, live, toasterId } = toastRoute(key, onHoverChange)
  const options = {
    ...(id !== undefined && { id }),
    description,
    icon: waiting ? <LoadingIndicator size="inline" /> : icon,
    action: action ? { label: noticeText(action.label), onClick: action.onClick } : undefined,
    onDismiss: () => finishToast(key, id, onDismiss, true),
    onAutoClose: () => finishToast(key, id, onAutoClose),
    className: passthrough ? 'gugu-notice-passthrough' : undefined,
    duration,
    ...(position || live ? { position } : {}),
    // A new toast shows in the window it was asked from (aux-layers; NoticeHost draws a strip in each pop-out). One
    // updated in place stays where it is: sonner keeps the field it is not given.
    ...(!live && { toasterId }),
  }

  logIfRead({ key, title, description, tier, variant })

  // 没显式给档位的调用行为一字不变。
  if (tier) return SONNER_BY_TIER[tier](title ?? '', { ...options, duration: duration ?? TOAST_DWELL_MS[tier] })
  return variant === 'destructive' ? sonner.error(title ?? '', options) : sonner(title ?? '', options)
}

// ── Hover on a toast strip, and closing a toast all the way ───────────────────────────────────────────────────────

/** Notices that asked for `onHoverChange`, by sonner id, with the strip (toasterId; undefined = the main one) they are in. */
const hoverListeners = new Map<string, { toasterId: string | undefined; listener: (hovering: boolean) => void }>()
const hoveredStrips = new Set<string | undefined>()

/**
 * The host (NoticeHost) reports the pointer on / off a toast strip — pressed counts as on, as sonner counts it when it
 * pauses the strip's timers. Every notice on that strip that listens hears it.
 */
export function setNoticeStripHovered(toasterId: string | undefined, hovering: boolean): void {
  if (hoveredStrips.has(toasterId) === hovering) return
  if (hovering) hoveredStrips.add(toasterId)
  else hoveredStrips.delete(toasterId)
  for (const { toasterId: strip, listener } of [...hoverListeners.values()]) if (strip === toasterId) listener(hovering)
}

/** sonner keeps a dismissed toast on screen (fading, still clickable) this long before unmounting it (TIME_BEFORE_UNMOUNT). */
const TOAST_EXIT_MS = 200
/** No host answered the dismissal (nothing mounted the strip): a close does not wait longer than this. */
const CLOSE_FALLBACK_MS = 1000
type Closing = { promise: Promise<void>; resolve: () => void; leaving: boolean }
/** Toasts on their way out, by sonner id: resolved once they are unmounted. */
const closing = new Map<string, Closing>()

function closingOf(id: string): Closing {
  const known = closing.get(id)
  if (known) return known
  let done!: () => void
  const entry: Closing = { promise: new Promise<void>((resolve) => (done = resolve)), resolve: () => { if (closing.get(id) === entry) closing.delete(id); done() }, leaving: false }
  closing.set(id, entry)
  return entry
}

/** Two frames: sonner unmounts with a state update, and React commits it on a later task — by the second frame it has. */
function afterCommit(callback: () => void): void {
  const frame = (next: () => void) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(() => next()) : setTimeout(next, 16))
  frame(() => frame(callback))
}

/** sonner started taking the toast away (dismissed or expired): it is off the screen once its exit is over and committed. */
function settleClosing(id: string): void {
  const entry = closingOf(id)
  entry.leaving = true
  setTimeout(() => afterCommit(entry.resolve), TOAST_EXIT_MS)
}

/**
 * Close a notice and resolve once it is off the screen — for a caller whose next step must not overlap it (a delete
 * that starts only when its undo notice, with 撤销 on it, is gone). Already gone ⇒ resolves at once; leaving ⇒ when it has left.
 */
export function closeNotice(key: string): Promise<void> {
  takeBack(key)
  const id = liveIds.get(key)
  if (id === undefined) {
    const leaving = [...closing].filter(([known]) => known.startsWith(`${key}#`)).map(([, entry]) => entry.promise)
    return Promise.all(leaving).then(() => undefined)
  }
  const entry = closingOf(id)
  dismissToast(key)
  setTimeout(() => { if (!entry.leaving) entry.resolve() }, CLOSE_FALLBACK_MS)
  return entry.promise
}

/** 用户读到的失败 / 告警原样落盘(只是本机日志):日志里的错误行说不清用户当时看见了哪一句。 */
/** A failure or a warning, the older destructive variant included: logged, and a card of one is drawn as such in the bell.
 * A toast is said where it happens and is not kept in the bell. Receipts are neither. */
function isEvent({ tier, variant }: Pick<Notice, 'tier' | 'variant'>): boolean {
  return tier === 'error' || tier === 'warning' || (!tier && variant === 'destructive')
}

function logIfRead({ key, title, description, tier, variant }: Pick<Notice, 'key' | 'title' | 'description' | 'tier' | 'variant'>): void {
  if (isEvent({ tier, variant })) {
    persistent().troubleAt = Date.now()
    const words = noticeText(description)
    noticeLog.warn({ tier: tier ?? 'error', key, title: noticeText(title), description: typeof words === 'string' ? words : undefined }, 'notice shown')
  }
}

/** When a failure or a warning was last said here, in any window of this run (0: none) — for what should not follow one. */
export function lastTroubleNoticeAt(): number {
  return persistent().troubleAt ?? 0
}

function dismissToast(key: string): void {
  const id = liveIds.get(key)
  if (id === undefined) return
  liveIds.delete(key)
  hoverListeners.delete(id)
  dismissedByApp.add(id)
  sonner.dismiss(id)
}

// ── 常驻:右上角那一叠卡,「以后再说」/ ✕ 收进铃铛 ───────────────────────────────────────────────────────────

/**
 * 一条常驻通知:就是那条 Notice,外加进来的先后(翻页按先后)。它离开了卡片叠(「以后再说」、✕、在用处就地决定)是它自己的状态
 * (`offDeck`,本机记住,重开窗口也还在):离开时往铃铛里记一条(lib/notification-center.ts),那一条只记下这一次,之后不再改;
 * `read` 是那一条读没读(铃铛里「全部标为已读」这里也算读了)。
 */
export type PersistentNotice = Notice & { key: string; seq: number; deferred: boolean; read: boolean }
type LiveNotice = Notice & { key: string; seq: number }

/**
 * 主 app 与会话页各是各的 bundle,模块变量不跨入口,所以挂在 globalThis 上(同 sonner 共用一份的道理):谁发的常驻都落到
 * 同一叠卡、同一个铃铛。`view` 是算出来的那份,卡片或铃铛变了就重算。`offDeck`:离开卡片叠的卡 → 它在铃铛里的那一条,
 * 和让它离开的账号(`by`)。
 */
interface PersistentStore {
  live: readonly LiveNotice[]
  view: readonly PersistentNotice[]
  offDeck: Map<string, OffDeck>
  listeners: Set<() => void>
  unwatch?: () => void
  troubleAt?: number
}
/** `inPlace`: off the deck only because a place is showing it, so it is back on the deck when that place goes. */
type OffDeck = { entry: string; by: string | null; matter?: string | null; inPlace?: boolean }
const PERSISTENT = Symbol.for('gugu.notice.persistent')
const OFF_DECK_KEY = 'gugu.notices.offDeck.v1'
function persistent(): PersistentStore {
  const holder = globalThis as { [PERSISTENT]?: PersistentStore }
  holder[PERSISTENT] ??= { live: [], view: [], offDeck: readOffDeck(), listeners: new Set() }
  return holder[PERSISTENT]
}
function readOffDeck(): Map<string, OffDeck> {
  try {
    const rows = JSON.parse(localStorage.getItem(OFF_DECK_KEY) ?? '[]') as [string, string, string | null, (string | null)?][]
    return new Map(rows.map(([key, entry, by, matter]) => [key, { entry, by, matter }]))
  } catch { return new Map() }
}
/** Off the deck or back on it: the card's own state, kept on this device so a closed card stays closed. */
function setOffDeck(key: string, entryKey: string | null, matter?: string, inPlace?: boolean): void {
  const { offDeck } = persistent()
  if (entryKey === null ? !offDeck.delete(key) : offDeck.get(key)?.entry === entryKey) return
  if (entryKey !== null) offDeck.set(key, { entry: entryKey, by: replicaAccount().id, matter, inPlace })
  try { localStorage.setItem(OFF_DECK_KEY, JSON.stringify([...offDeck].map(([k, v]) => [k, v.entry, v.by, v.matter]))) } catch { /* The window keeps it. */ }
}
function refresh(): void {
  const store = persistent()
  store.view = store.live.map((notice) => {
    const entryKey = store.offDeck.get(notice.key)?.entry
    // An entry the bell no longer keeps (older than its 7 days) was seen long ago.
    return { ...notice, deferred: entryKey !== undefined, read: entryKey !== undefined && (entryOf(entryKey)?.read ?? true) }
  })
  for (const listener of store.listeners) listener()
}
function publish(live: readonly LiveNotice[]): void {
  const store = persistent()
  store.live = live
  // Read is the bell entry's: 「全部标为已读」 there is read here too.
  store.unwatch ??= subscribeEntries(refresh)
  refresh()
}
let persistentSeq = 0

/** A card closed before `matter` was kept has none: it stays closed. */
function isAnother(closed: string | null | undefined, matter: string): boolean {
  return closed != null && closed !== matter
}

function showPersistent(notice: Notice): string {
  const key = notice.key ?? `notice#${++persistentSeq}`
  const { live, offDeck } = persistent()
  const current = live.find((entry) => entry.key === key)
  const title = noticeText(notice.title) ?? ''
  const changed = current === undefined || (noticeText(current.title) ?? '') !== title
  if (changed || current.tier !== notice.tier) logIfRead({ ...notice, key })
  // 离开卡片叠的,同一件事还在原样往前走(进度在动、说明在变)就还不在卡片叠上;这个窗口里换了说法 = 进到了新的状态
  // (可用 → 已就绪、安装中 → 失败),是新的事:它回到卡片叠上。铃铛里那一条照旧。认不认得一条只看 key。
  // Shown where it is decided (`shownInline`): never on the deck, one entry in the bell. Once it is not, it is a deck
  // card, unless the person had already put it away.
  if ((offDeck.get(key)?.inPlace && !notice.shownInline) || (notice.matter === undefined ? current && changed : !notice.waiting && isAnother(offDeck.get(key)?.matter, notice.matter))) setOffDeck(key, null)
  const next: LiveNotice = { ...notice, key, seq: current?.seq ?? ++persistentSeq }
  publish(current ? live.map((entry) => (entry === current ? next : entry)) : [...live, next])
  if (notice.shownInline && !offDeck.has(key)) putInBell(key, false)
  return key
}

let cardSeq = 0
/** The card leaves the deck: one bell entry for this time, with the words it has now. */
function putInBell(key: string, read: boolean): void {
  const notice = persistent().live.find(entry => entry.key === key)
  if (!notice) return
  const at = Date.now()
  const entryKey = `card:${key}@${at}.${++cardSeq}`
  const { bell } = notice
  addEntry({ key: entryKey, kind: 'card', at, read, title: bell?.name ?? noticeText(notice.title) ?? '',
    detail: bell?.what, link: notice.link, tone: isEvent(notice) ? 'error' : 'info', tier: notice.tier ?? (notice.variant === 'destructive' ? 'error' : undefined) })
  setOffDeck(key, entryKey, notice.matter, notice.shownInline)
  refresh()
}

/** The standing card of this key goes (its producer took it back); its bell entries stay as they were. */
function takeBack(key: string): void {
  if (!persistent().live.some((notice) => notice.key === key)) return
  setOffDeck(key, null)
  removeCard(key)
}

function removeCard(key: string): void {
  const { live } = persistent()
  if (live.some((notice) => notice.key === key)) publish(live.filter((notice) => notice.key !== key))
}

/** 常驻通知的读口:卡片叠(NoticeHost)读还在卡片上的;铃铛读通知中心,点一行时用这里的动作。 */
export const persistentNotices = {
  subscribe(listener: () => void): () => void {
    const { listeners } = persistent()
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  },
  read: (): readonly PersistentNotice[] => persistent().view,
  /** The person put this card off the deck, in this run or an earlier one: raising it again will not bring it back. */
  closed(key: string): boolean { return persistent().offDeck.has(key) },
  /** 用户在卡片上点了「以后再说」:这条离开卡片叠,铃铛里记一条未读、计数,还能处理。 */
  defer(key: string): void { putInBell(key, false) },
  /** 用户在卡片上点了 ✕:看过了。铃铛里记一条已读、不计数;同一件事再来不再回到卡片叠。 */
  close(key: string): void { if (!persistent().offDeck.has(key)) putInBell(key, true) },
  /** 在铃铛里点开了一张卡,卡身本身就是要做的事(一个提问、一张表):回到卡片叠的最前面,摆到人面前。 */
  reopen(key: string): void {
    const { live, offDeck } = persistent()
    const current = live.find(entry => entry.key === key)
    if (!current || !offDeck.has(key)) return
    setOffDeck(key, null)
    // Last in the list = the card the deck shows.
    publish([...live.filter(entry => entry !== current), current])
  },
}

/**
 * 收掉一条(按它的 key),不管它在哪个位置。不算用户关的(不回调 onDismiss)。
 * For a matter that is over: a card's closed state is forgotten, so the next time it happens it shows again. That holds
 * when the card is not up too (the matter ended while another account was on screen, or the app was closed), for what
 * the account now signed in closed: most keys are the same across accounts, and one account reading 「nothing」 says
 * nothing about another's matter. Call it only on something actually read: 「not read yet」 is not 「over」.
 */
export function dismissNotice(key: string): void {
  takeBack(key)
  if (persistent().offDeck.get(key)?.by === replicaAccount().id) setOffDeck(key, null)
  dismissToast(key)
}

/**
 * The notice's raiser is going away (a component unmounts, an account's watch stops), not the matter: the notice leaves
 * the screen and whether the person closed the card stays, so raising it again does not bring a closed card back.
 */
export function withdrawNotice(key: string): void {
  removeCard(key)
  dismissToast(key)
}

/**
 * 声明式提示随渲染更新,卸载时撤下(关过的仍算关过)。没有要说的时候分两种:`null` = 这件事结束了(dismissNotice);
 * `undefined` = 还不知道结束没结束(还没读到、这一处此刻不管它):撤下,关过的仍算关过。动态内容的状态由调用方持有。
 */
export function useNotice(key: string, notice: NoticeSpec | null | undefined): void {
  useEffect(() => {
    if (notice) notify({ ...notice, key })
    else if (notice === null) dismissNotice(key)
    else withdrawNotice(key)
  })
  useEffect(() => () => withdrawNotice(key), [key])
}
