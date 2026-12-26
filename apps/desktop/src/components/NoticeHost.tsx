import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { Toaster } from 'sonner'
import { useTranslation } from 'react-i18next'
import { readEffectiveHostTheme, subscribeToHostTheme } from '@renderer/lib/theme/host-theme'
import { readAuxLayers, subscribeAuxLayers } from '@renderer/app/aux-layers'
import { noticeText, persistentNotices, type PersistentNotice } from '@/lib/notices'
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator'
import { AlertTriangle, ChevronLeft, ChevronRight, CheckCircle2, Info, X } from '@/lib/icons'
import { Button } from './ui/Button'
import { IconButton } from './ui/IconButton'
import './notice-host.css'
import { useNoticeComposerAnchor } from './notice-host-position'
import { StripHover } from './notice-strip-hover'

const CHANGED = 'gugu:notice-host-changed'
let hostSeq = 0

/**
 * 「谁来画」(#137):同一个文档里通知宿主只有一个在画。认领记在 `<html>` 上而不是模块变量里,
 * 因为主 app 与会话页两个入口各是各的 bundle,模块变量不跨入口。
 *  · 先到先得;画的那个卸载了,留着的接着认领(不然提示凭空消失)。
 *  · 主 app 的比会话页的优先:会话页是主 app 里的一块(平时隐藏在别的页面后面),主 app 重挂(登录 / 登出换了一棵树)时
 *    会话页会先接手,主 app 的新宿主一挂上就从它手里接回来,❌ 让提示留在一个看不见的宿主里。
 *  · 会话页单独成一个文档(没有主 app)时,由它自己画。
 */
function canClaim(holder: string | undefined, embedded: boolean): boolean {
  return !holder || (!embedded && holder.startsWith('embedded:'))
}
function useDocumentClaim(claim: 'noticeHost', embedded: boolean): boolean {
  // 能认领就在第一次渲染里就画出来:认领者一换,提示条就换一个挂上;sonner 会给新挂上的提示条补上还开着的提示,
  // 第一次渲染就画,同一次挂载里子组件发的提示也落在这一条上。认领本身仍在下面的 layout effect 里做,认不到再收回。
  const [owner, setOwner] = useState(() => canClaim(document.documentElement.dataset[claim], embedded))
  useLayoutEffect(() => {
    const root = document.documentElement
    const me = `${embedded ? 'embedded' : 'app'}:${++hostSeq}`
    let owned = false
    const settle = () => {
      const holder = root.dataset[claim]
      if (owned) {
        // 被主 app 的接走了:放手。
        if (holder !== me) {
          owned = false
          setOwner(false)
        }
        return
      }
      if (!canClaim(holder, embedded)) return setOwner(false)
      root.dataset[claim] = me
      owned = true
      setOwner(true)
      document.dispatchEvent(new Event(CHANGED))
    }
    settle()
    document.addEventListener(CHANGED, settle)
    return () => {
      document.removeEventListener(CHANGED, settle)
      if (!owned || root.dataset[claim] !== me) return
      delete root.dataset[claim]
      document.dispatchEvent(new Event(CHANGED))
    }
  }, [claim, embedded])
  return owner
}

/**
 * 全 app 唯一的通知宿主(lib/notices 的两个位置都画在这里):
 *  · 转瞬的提示条:composer 上方居中(看得见 composer / 手机 tab 栏时贴其上沿 8px,以它为中线),一次一条。
 *  · 常驻的那一叠卡:右上角、窗口按钮车道下面,在所有弹窗之下(--z-notice),一次露一张。
 * 两处的每一条都带关闭钮,由这里给(提示条的 `closeButton`、卡片的 ✕),❌ 交给发提示的一方按条决定(gugu-dev#1914)。
 */
export function NoticeHost({ closeLabel, embedded = false }: { closeLabel?: string; /** 会话页里的那一份(见上)。 */ embedded?: boolean }) {
  // 主题真值读全局订阅,❌ 读 React 上下文:会话页是另一棵根,拿不到主 app 的 ThemeContext。
  const theme = useSyncExternalStore(subscribeToHostTheme, readEffectiveHostTheme, () => 'light' as const)
  const owner = useDocumentClaim('noticeHost', embedded)
  // Each pop-out window has its own strip: a toast asked from there shows there (lib/notices `toasterId`, aux-layers).
  const popOuts = useSyncExternalStore(subscribeAuxLayers, readAuxLayers, readAuxLayers)
  if (!owner) return null
  return (
    <>
      <NoticeStrip doc={document} theme={theme} closeLabel={closeLabel} />
      {popOuts.map(({ doc, layer, toasterId }) => createPortal(
        <NoticeStrip doc={doc} toasterId={toasterId} theme={theme} closeLabel={closeLabel} />, layer, toasterId))}
      <NoticeDeck />
    </>
  )
}

const TIER_ICON = { error: AlertTriangle, warning: AlertTriangle, success: CheckCircle2, info: Info } as const
/** The strip draws the deck's own marks: the same notice reads the same in both places. */
const STRIP_ICON = {
  error: <TIER_ICON.error size={16} />, warning: <TIER_ICON.warning size={16} />, success: <TIER_ICON.success size={16} />, info: <TIER_ICON.info size={16} />,
  close: <X size={14} />,
}

/** Each document anchors its strip to its own compose surface. */
function NoticeStrip({ doc, toasterId, theme, closeLabel }: {
  doc: Document; toasterId?: string; theme: ReturnType<typeof readEffectiveHostTheme>; closeLabel?: string
}) {
  const endTouchRef = useRef<(() => void) | null>(null)
  const anchor = useNoticeComposerAnchor(doc)
  const offset = anchor && { bottom: anchor.bottom }
  return <StripHover toasterId={toasterId} endTouchRef={endTouchRef}>
    <Toaster
      id={toasterId} endTouchRef={endTouchRef}
      className={anchor ? 'gugu-notices gugu-notices-above-composer' : 'gugu-notices'}
      style={{ '--width': 'min(440px, 100vw - 24px)', ...(anchor && { '--gugu-notice-center': `${anchor.center}px` }) } as React.CSSProperties}
      icons={STRIP_ICON}
      position="bottom-center" visibleToasts={1} closeButton offset={offset} mobileOffset={offset}
      theme={theme} toastOptions={closeLabel ? { closeButtonAriaLabel: closeLabel } : undefined}
    />
  </StripHover>
}

const ALERT_TIERS: readonly PersistentNotice['tier'][] = ['error', 'warning']

// @@@phone-deck-in-shell The phone shell is a fixed box, so its menus and sheets are stacked inside it: a deck drawn
// outside paints above all of them whatever their z-index, and the card hid the first row of a chat's menu.
let deckSlot: HTMLElement | null = null
const deckSlotListeners = new Set<() => void>()
function setDeckSlot(node: HTMLElement | null): void {
  deckSlot = node
  for (const listener of deckSlotListeners) listener()
}
function subscribeDeckSlot(listener: () => void): () => void {
  deckSlotListeners.add(listener)
  return () => { deckSlotListeners.delete(listener) }
}
const readDeckSlot = () => deckSlot

/** Where the phone shell has the deck drawn, so that it shares a stacking order with the shell's popups. */
export function NoticeDeckSlot({ tab, atRoot }: { tab: string; atRoot: boolean }) {
  return <div ref={setDeckSlot} className="contents" data-under-pinned-row={(atRoot && tab === 'chats') || undefined} />
}

/** 右上角那一叠:还在卡片上的常驻通知(没收进铃铛的),露最新的一张,「‹ 1/N ›」翻其余,后面的卡从底下露出边来。 */
function NoticeDeck() {
  const { t } = useTranslation('common')
  const all = useSyncExternalStore(persistentNotices.subscribe, persistentNotices.read, persistentNotices.read)
  const list = all.filter((notice) => !notice.deferred && notice.shownInline !== true)
  const [pick, setPick] = useState<string>()
  const slot = useSyncExternalStore(subscribeDeckSlot, readDeckSlot, readDeckSlot)
  if (list.length === 0) return null
  // 停在用户翻到的那一张;它没了(或还没翻过)就露最新进来的那张。
  const index = Math.max(0, pick === undefined ? list.length - 1 : list.findIndex((notice) => notice.key === pick))
  const step = (by: number) => setPick(list[(index + by + list.length) % list.length].key)
  const pager = list.length > 1 && (
    <div className="gugu-notice-pager" aria-label={t('notice.position', { index: index + 1, total: list.length })}>
      <IconButton size="sm" aria-label={t('notice.previous')} onClick={() => step(-1)}><ChevronLeft size={14} /></IconButton>
      <span>{index + 1}/{list.length}</span>
      <IconButton size="sm" aria-label={t('notice.next')} onClick={() => step(1)}><ChevronRight size={14} /></IconButton>
    </div>
  )
  const deck = (
    <div className="gugu-notice-deck" data-testid="notice-deck" data-count={list.length}>
      {list.length > 1 && <div className="gugu-notice-deck-peek" data-depth={list.length > 2 ? 2 : 1} aria-hidden />}
      <NoticeCard notice={list[index]} pager={pager} onLater={() => persistentNotices.defer(list[index].key)} onClose={() => persistentNotices.close(list[index].key)} />
    </div>
  )
  return slot ? createPortal(deck, slot) : deck
}

/** 一张常驻通知卡(卡片叠里那张):「以后再说」= 收进铃铛、未读;✕ = 收进铃铛、已读(lib/notices)。 */
function NoticeCard({ notice, pager, onLater, onClose }: {
  notice: PersistentNotice; pager?: React.ReactNode; onLater: () => void; onClose: () => void
}) {
  const { t } = useTranslation('common')
  const { action, cancel, tier } = notice
  const TierIcon = TIER_ICON[tier ?? 'info']
  const icon = notice.waiting ? <LoadingIndicator size="inline" /> : notice.icon ?? <TierIcon size={16} />
  return <section className="gugu-notice-card" data-tier={notice.waiting ? undefined : notice.tier} data-notice-key={notice.key} data-testid={notice.testId} data-phase={notice.phase}
    role={ALERT_TIERS.includes(tier) ? 'alert' : 'status'}>
    <div className="gugu-notice-card-icon">{icon}</div>
    <div className="gugu-notice-card-body">
      {notice.title && <div className="gugu-notice-card-title">{noticeText(notice.title)}</div>}
      {notice.description && <div className="gugu-notice-card-description">{noticeText(notice.description)}</div>}
      {(pager || action) && <div className="gugu-notice-card-actions">
        {pager}
        <span className="gugu-notice-card-spacer" />
        {action && <span className="gugu-notice-card-buttons">
          <Button size="sm" variant="ghost" onClick={cancel?.onClick ?? onLater} data-testid={cancel?.testId}>{cancel ? noticeText(cancel.label) : t('notice.later')}</Button>
          <Button size="sm" variant="primary" onClick={action.onClick} disabled={action.busy} data-testid={action.testId}>{noticeText(action.label)}</Button>
        </span>}
      </div>}
    </div>
    <IconButton size="sm" className="gugu-notice-card-close" aria-label={t('notice.close')} data-notice-close="" onClick={onClose}><X size={14} /></IconButton>
  </section>
}
