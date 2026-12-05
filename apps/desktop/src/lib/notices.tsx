import { useEffect, type ReactNode } from 'react'
import { toast as sonner } from 'sonner'
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator'
import { Button } from '@/components/ui/Button'
import { TOAST_DWELL_MS, type ToastTier } from './messages/toastTiers'
import { rendererLogger } from './log'
import { requestToasterId } from '@renderer/app/aux-layers'

const noticeLog = rendererLogger('notice')

/**
 * 唯一提示出口(#137)。NoticeHost 画提示并统一给关闭钮，调用方用同一个 key 更新原条或切换位置。
 * 转瞬提示默认在输入区上方，也可放右下角。`duration: Infinity` 留在原位，等用户处理。
 * 常驻提示在窗控下方、弹窗之下（--z-notice）翻阅。「以后再说」收到铃铛，从铃铛清掉才回调 onDismiss。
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

export interface Notice {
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
  /** 这件事还没完、要你做个决定:进右上角那一叠卡(收起后在铃铛里),不按停留消失。 */
  ongoing?: boolean
  /** This decision is already visible at its point of use. Keep it available from the notification list. */
  shownInline?: boolean
  /** 在等:图标是产品里唯一的那个加载态(loading-state spec),❌ 另画 spinner。 */
  waiting?: boolean
  action?: { label: NoticeText; onClick: () => void }
  /**
   * Transient only: a second, quieter button before `action` (「稍后」). The two are drawn as the deck card's buttons
   * (NoticeHost: small ghost + primary) on their own row; clicking either closes the toast.
   */
  secondaryAction?: { label: NoticeText; onClick: () => void }
  icon?: ReactNode
  /** 转瞬的:带一次性动作(撤销)的要留够点它的时间;不给就是档位的停留。 */
  duration?: number
  position?: 'bottom-right'
  /**
   * 用户亲手关掉了这一条(关闭钮 / 滑走)。`dismissNotice` 收的、同 key 换内容 / 换位置的都**不**算 ——
   * sonner 对程序收的那条也会回调,而且晚一帧:那时同 key 可能已经是新的一条,调用方按 key 记的状态分不出是哪一条。
   */
  onDismiss?: () => void
  /** The visible notice expired; callers may release state scoped to that notice. */
  onAutoClose?: () => void
  /**
   * Transient only. The pointer is on (or pressed on) the toast strip this notice is in — the same condition under which
   * the strip pauses every toast's own timer. A caller that runs a clock alongside the notice (an undo window) pauses with
   * it, so the two cannot drift apart. Reported by the host; called with `true` at once if the strip is already hovered.
   */
  onHoverChange?: (hovering: boolean) => void
}

/**
 * key → 它此刻在 sonner 里的 id。一条提示结束了(被收、被关、到点消失)这个 id 就作废,同 key 再发是新的一条:
 *  · sonner 的收(dismiss)排到下一帧才执行,同 id 紧接着再发,新的那条会被这次收顺手杀掉,还会触发它的 onDismiss
 *    (实测:新建页切到项目页,离线提示没了、而且被当成用户关的,不再回来);
 *  · 同 id 的更新是 `{...旧的, ...新的}`,沿用结束了的 id 就会继承上一条的字段。
 * 还活着的同 key 提示照旧原地更新(同一个 id)。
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

export function notify(notice: Notice): string | number {
  const { key } = notice
  if (notice.ongoing) {
    if (key !== undefined) dismissToast(key)
    return showPersistent(notice)
  }
  if (key !== undefined) persistent().remove(key)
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
  const { key, tier, variant, waiting, action, secondaryAction, icon, duration, position, onDismiss, onAutoClose, onHoverChange } = notice
  const title = noticeText(notice.title)
  const description = noticeText(notice.description)
  // 转瞬的确认(成功 / 提示、没有动作)点击穿透,别挡住下面的按钮一个停留周期;只有它的关闭钮接点击(notice-host.css)。
  const passthrough = !action && (tier === 'success' || tier === 'info')
  // 每个字段都显式给(没有就是 undefined):sonner 更新同 id 的提示时是 `{...旧的, ...新的}`,省略的字段会沿用上一次。
  const route = toastRoute(key, onHoverChange)
  const { live, toasterId } = route
  // Two buttons close the toast themselves, so it needs an id even without a key.
  const id = route.id ?? (secondaryAction ? `notice#${++idSeq}` : undefined)
  // Answering is not dismissing (no onDismiss), as with sonner's own buttons: close it the way the app does.
  const closeWith = (run: () => void) => () => {
    run()
    if (key !== undefined) dismissToast(key)
    else if (id !== undefined) { dismissedByApp.add(id); sonner.dismiss(id) }
  }
  const options = {
    ...(id !== undefined && { id }),
    description,
    icon: waiting ? <LoadingIndicator size="inline" /> : icon,
    action: action && secondaryAction
      ? <div className="gugu-notice-card-actions">
        <span className="gugu-notice-card-spacer" />
        <Button size="sm" variant="ghost" onClick={closeWith(secondaryAction.onClick)}>{noticeText(secondaryAction.label)}</Button>
        <Button size="sm" variant="primary" onClick={closeWith(action.onClick)}>{noticeText(action.label)}</Button>
      </div>
      : action ? { label: noticeText(action.label), onClick: action.onClick } : undefined,
    onDismiss: () => finishToast(key, id, onDismiss, true),
    onAutoClose: () => finishToast(key, id, onAutoClose),
    // Two buttons do not fit beside the words: they take their own row under them (notice-host.css).
    className: passthrough ? 'gugu-notice-passthrough' : secondaryAction ? 'gugu-notice-two-actions' : undefined,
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
  persistent().remove(key)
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
function logIfRead({ key, title, description, tier, variant }: Pick<Notice, 'key' | 'title' | 'description' | 'tier' | 'variant'>): void {
  if (tier === 'error' || tier === 'warning' || (!tier && variant === 'destructive')) {
    const words = noticeText(description)
    noticeLog.warn({ tier: tier ?? 'error', key, title: noticeText(title), description: typeof words === 'string' ? words : undefined }, 'notice shown')
  }
}

function dismissToast(key: string): void {
  const id = liveIds.get(key)
  if (id === undefined) return
  liveIds.delete(key)
  hoverListeners.delete(id)
  dismissedByApp.add(id)
  sonner.dismiss(id)
}

// ── 常驻:右上角那一叠卡,「以后再说」收进铃铛 ─────────────────────────────────────────────────────────────

/** 一条常驻通知:就是那条 Notice,外加进来的先后(翻页按先后)和它在哪 —— 卡片叠里,还是用户收进了铃铛。 */
export type PersistentNotice = Notice & { key: string; seq: number; deferred: boolean }

export function isInboxNotice(notice: PersistentNotice): boolean {
  return notice.deferred || notice.shownInline === true
}

/**
 * 常驻通知的状态。主 app 与会话页各是各的 bundle,模块变量不跨入口,所以挂在 globalThis 上(同 sonner 共用一份的道理):
 * 谁发的常驻都落到同一叠卡、同一个铃铛。
 */
interface PersistentStore {
  list: readonly PersistentNotice[]
  listeners: Set<() => void>
  remove(key: string): PersistentNotice | undefined
}
const PERSISTENT = Symbol.for('gugu.notice.persistent')
function persistent(): PersistentStore {
  const holder = globalThis as { [PERSISTENT]?: PersistentStore }
  holder[PERSISTENT] ??= {
    list: [],
    listeners: new Set(),
    remove(key) {
      const gone = this.list.find((notice) => notice.key === key)
      if (gone) publish(this.list.filter((notice) => notice !== gone))
      if (gone?.deferred) rememberDeferred(key, null)
      return gone
    },
  }
  return holder[PERSISTENT]
}
function publish(list: readonly PersistentNotice[]): void {
  const store = persistent()
  store.list = list
  for (const listener of store.listeners) listener()
}
let persistentSeq = 0

/**
 * 收进铃铛的 key 和当时的标题,记在 sessionStorage:窗口重载后，发通知的一方再发同一条（同标题），它还在铃铛里，
 * 不回到卡片叠上。只活到这个窗口关掉;重启 app 再提一次。
 */
const DEFERRED_STORAGE = 'gugu.notice.deferred'
function deferredTitles(): Record<string, string> {
  return JSON.parse(sessionStorage.getItem(DEFERRED_STORAGE) ?? '{}') as Record<string, string>
}
function rememberDeferred(key: string, title: string | null): void {
  const titles = deferredTitles()
  if (title === null) delete titles[key]
  else titles[key] = title
  sessionStorage.setItem(DEFERRED_STORAGE, JSON.stringify(titles))
}

function showPersistent(notice: Notice): string {
  const key = notice.key ?? `notice#${++persistentSeq}`
  const { list } = persistent()
  const current = list.find((entry) => entry.key === key)
  const title = noticeText(notice.title) ?? ''
  const sameTitle = current !== undefined && (noticeText(current.title) ?? '') === title
  if (!sameTitle || current.tier !== notice.tier) logIfRead({ ...notice, key })
  // 用户收进铃铛的,同一件事还在原样往前走(进度在动、说明在变)就还在铃铛里;换了标题 = 进到了新的状态
  // (可用 → 已就绪、安装中 → 失败),是一个新的决定,回到卡片叠上。
  const deferred = current ? current.deferred && sameTitle : deferredTitles()[key] === title
  if (current?.deferred && !deferred) rememberDeferred(key, null)
  const next: PersistentNotice = { ...notice, key, seq: current?.seq ?? ++persistentSeq, deferred }
  publish(current ? list.map((entry) => (entry === current ? next : entry)) : [...list, next])
  return key
}

/** 常驻通知的读口:卡片叠(NoticeHost)和铃铛列表(NeedsYouHost)读同一份。 */
export const persistentNotices = {
  subscribe(listener: () => void): () => void {
    const { listeners } = persistent()
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  },
  read: (): readonly PersistentNotice[] => persistent().list,
  /** 用户在卡片上点了「以后再说」/ ✕:这条离开卡片叠,收进铃铛,还在、还能处理。不算关掉(不回调 onDismiss)。 */
  defer(key: string): void {
    const { list } = persistent()
    const current = list.find(entry => entry.key === key)
    if (!current) return
    publish(list.map((entry) => (entry.key === key ? { ...entry, deferred: true } : entry)))
    rememberDeferred(key, noticeText(current.title) ?? '')
  },
  /** 用户在铃铛里把它清掉了:这才是「关掉」,回调 onDismiss(调用方据此记住不再提)。 */
  clear(key: string): void {
    persistent().remove(key)?.onDismiss?.()
  },
}

/** 收掉一条(按它的 key),不管它在哪个位置。没有这条 = 什么都不发生。不算用户关的(不回调 onDismiss)。 */
export function dismissNotice(key: string): void {
  persistent().remove(key)
  dismissToast(key)
}

/** 声明式提示随渲染更新，给 null 或卸载时收掉。动态内容的状态由调用方持有。 */
export function useNotice(key: string, notice: Omit<Notice, 'key'> | null): void {
  useEffect(() => {
    if (notice) notify({ ...notice, key })
    else dismissNotice(key)
  })
  useEffect(() => () => dismissNotice(key), [key])
}
