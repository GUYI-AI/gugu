import { useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { readsKeyboardInset } from '@gugu/session-ui/react/primitives'
import { useTranslation } from 'react-i18next'
import {
  PhoneChatChevronLeft, PhoneChatEllipsis, PhoneMessageCopy, PhoneMessageDelete, PhoneMessageDownload, PhoneMessageForward,
  PhoneMessageReply, PhoneMessageSelectText, PhoneMessageSticker, type IconComponent,
} from '@/lib/icons'
import { Menu, MenuItem } from '../ui/Menu'
import { DeferredReactionCatalog, DeferredReactionStrip } from './messageActionModules'
import type { MessageActionItem } from './messageActionItems'
import { useBackLayer } from '../ui/sheetStack'
import { LIFT_SCALE, phoneMenuGrid, phoneMenuLayout, type PhoneMenuLayout, type Rect } from './phoneMessageMenuLayout'
import { usePhoneMenuSlide } from './phoneMenuSlide'
import './phoneMessageMenu.css'

/** A long press lifts the selected bubble and opens the shared message actions. */
// Owner 11-05 chose the dimmed backdrop and lifted bubble. Reuse the desktop actions, placed around the bubble because phones have no hover.
// Owner 12-12: the actions are a grid of icon cells under the bubble, not a column of rows, so the bubble keeps the height.
export function PhoneMessageMenu({ open, bubble, touchY, mine, top, more, reactionsDisabled, onReact, onClose }: {
  open: boolean
  bubble: RefObject<HTMLElement | null>
  touchY: number
  mine: boolean
  /** The message table laid out by menuLayout (menu-table.ts): the same order and 更多 as the desktop menu. */
  top: MessageActionItem[]
  more: MessageActionItem[]
  reactionsDisabled: boolean
  onReact: (emoji: string) => void
  onClose: () => void
}) {
  const { t } = useTranslation('messaging')
  return <Menu open={open} x={0} y={0} ariaLabel={t('message.actions.more')} onClose={onClose}
    popupClassName="gg-phone-menu" popupRef={readsKeyboardInset} backdropClassName="gg-phone-menu-scrim">
    <PhoneMenuBody bubble={bubble} touchY={touchY} mine={mine} top={top} more={more} reactionsDisabled={reactionsDisabled} onReact={onReact} onClose={onClose} />
  </Menu>
}

function PhoneMenuBody({ bubble, touchY, mine, top, more, reactionsDisabled, onReact, onClose }: Omit<Parameters<typeof PhoneMessageMenu>[0], 'open'>) {
  const { t } = useTranslation('messaging')
  // @@@phone-menu-panel — 气泡下面那块只换内容:一格格动作、「更多」那几行、全部表情。外框同宽同圆角,回应条和气泡留在原处;
  // 放不下才一起往上让,让的时候滑过去(usePhoneMenuSlide),❌ 整块闪到新位置。
  const [panel, setPanel] = useState<'actions' | 'more' | 'reactions'>('actions')
  const switched = useRef(false)
  const show = (next: typeof panel) => { switched.current = true; setPanel(next) }
  useBackLayer(() => show('actions'), panel !== 'actions') // Android Back = back to the grid of actions
  const [layout, setLayout] = useState<PhoneMenuLayout & { from: number }>()
  const frameRef = useRef<HTMLDivElement>(null)
  const reactionsRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const previewRef = useRef<HTMLDivElement>(null)
  // 打开那一刻气泡在哪:之后原气泡藏起来、列表也可能滚动,版面只认这一份。
  const origin = useRef<PhoneMenuOrigin>(undefined)

  useLayoutEffect(() => {
    const source = bubble.current
    const preview = previewRef.current
    if (!source || !preview) return
    const r = source.getBoundingClientRect()
    origin.current = { rect: { top: r.top, left: r.left, width: r.width, height: r.height }, radius: getComputedStyle(source).borderRadius }
    // 预览是原气泡的一份静态拷贝:只给人看,❌ 可点、❌ 进无障碍树(真身还在原处,菜单收起就回来)。
    const copy = source.cloneNode(true) as HTMLElement
    for (const el of [copy, ...copy.querySelectorAll('[id], [data-testid]')]) { el.removeAttribute('id'); el.removeAttribute('data-testid') }
    copy.style.width = `${r.width}px`
    copy.style.maxWidth = 'none'
    // The page's own font, ❌ the overlay's: a wider one wraps the time onto a line the preview cuts off.
    copy.style.fontFamily = getComputedStyle(source).fontFamily
    copy.style.visibility = 'visible'
    copy.inert = true
    preview.replaceChildren(copy)
    // 真身让位给浮起的那份,收起动画落回原处、浮层卸载时再露出来 —— 看上去就是同一条气泡浮起又落下。
    source.style.visibility = 'hidden'
    return () => { source.style.visibility = '' }
  }, [bubble])

  // The strip and the catalog load lazily, and the panel's height follows what it shows.
  useLayoutEffect(() => {
    const measure = () => {
      const frame = frameRef.current
      const popup = frame?.parentElement
      const host = popup?.getBoundingClientRect()
      // offset* 是没变形的尺寸:它们正带着 scale 弹出来,getBoundingClientRect 量到的是缩小的那一帧。
      const size = (el: HTMLElement | null) => ({ width: el?.offsetWidth ?? 0, height: el?.offsetHeight ?? 0 })
      if (!origin.current || !frame || !popup || !host) return
      const bubble = { ...origin.current.rect, top: origin.current.rect.top - host.top, left: origin.current.rect.left - host.left }
      const next = phoneMenuLayout({
        bubble, touchY: touchY - host.top, mine,
        viewport: phoneMenuVisibleFrame(frame, popup, host),
        reactions: size(reactionsRef.current),
        // Its full height: a capped list (maxHeight, it scrolls) must not measure as the cap and stay capped.
        list: { width: listRef.current?.offsetWidth ?? 0, height: listRef.current?.scrollHeight ?? 0 },
      })
      setLayout({ ...next, from: bubble.top + next.clipTop - next.preview.top })
    }
    measure()
    const observer = new ResizeObserver(measure)
    for (const el of [frameRef.current, reactionsRef.current, listRef.current]) if (el) observer.observe(el)
    const visual = window.visualViewport
    visual?.addEventListener('resize', measure)
    visual?.addEventListener('scroll', measure)
    window.addEventListener('resize', measure)
    return () => {
      observer.disconnect()
      visual?.removeEventListener('resize', measure)
      visual?.removeEventListener('scroll', measure)
      window.removeEventListener('resize', measure)
    }
  }, [panel, touchY, mine])
  // The preview's copy moves inside it when a long message's clipping changes.
  usePhoneMenuSlide(switched, () => [previewRef.current, previewRef.current?.firstElementChild, reactionsRef.current, listRef.current], layout)
  const grid = phoneMenuGrid(top, more)
  const cells = grid.cells.length + (grid.more.length > 0 ? 1 : 0)
  return <>
    <div ref={frameRef} className="gg-phone-menu-frame" aria-hidden />
    <div ref={previewRef} className="gg-phone-menu-preview" aria-hidden onClick={onClose} data-mine={mine || undefined} data-centred={layout?.centred || undefined}
      data-clipped-top={(layout?.clipTop ?? 0) > 0 || undefined} data-clipped-bottom={layout && origin.current && layout.clipTop + layout.preview.height < origin.current.rect.height || undefined}
      style={phoneMenuPreviewStyle(layout, origin.current)} />
    {!reactionsDisabled && (
      <div ref={reactionsRef} className="gg-phone-menu-reactions" data-mine={mine || undefined}
        style={placePhoneMenuBox(layout?.reactions, { '--origin': mine ? '100% 100%' : '0 100%' } as CSSProperties)}>
        <DeferredReactionStrip menu onPick={onReact} onClose={onClose} expanded={panel === 'reactions'} onExpandedChange={(open) => show(open ? 'reactions' : 'actions')} />
      </div>
    )}
    <div ref={listRef} className="gg-phone-menu-list" data-testid="message-action-menu"
      style={placePhoneMenuBox(layout?.list, { maxHeight: layout?.list.maxHeight, '--origin': mine ? '100% 0' : '0 0' } as CSSProperties)}>
      {panel === 'reactions' ? (
        <div className="gg-phone-menu-catalog"><DeferredReactionCatalog menu onPick={onReact} onClose={onClose} /></div>
      ) : panel === 'more' ? <>
        <MenuItem icon={<PhoneChatChevronLeft size={22} strokeWidth={1.7} />} closeOnClick={false} className="gg-phone-menu-back"
          onClick={() => show('actions')} data-testid="message-action-more-back">{t('message.actions.more')}</MenuItem>
        {renderPhoneMenuRows(grid.more, onClose)}
      </> : (
        // Five cells or fewer make one row; more make rows of four (two at most: phoneMenuGrid).
        <div className="gg-phone-menu-grid" data-one-row={cells <= 5 || undefined}>
          {grid.cells.map((item) => <PhoneMenuCell key={item.key} item={item} onClose={onClose} />)}
          {grid.more.length > 0 && (
            <MenuItem icon={<PhoneChatEllipsis size={22} strokeWidth={1.7} className="gg-phone-menu-ellipsis" />} closeOnClick={false} className="gg-phone-menu-cell" data-testid="message-action-more"
              onClick={() => show('more')}><>{t('message.actions.more')}</></MenuItem>
          )}
        </div>
      )}
    </div>
  </>
}

/** The fixed popup can be collision-shifted independently of the part of the screen the user actually sees. */
function phoneMenuVisibleFrame(frame: HTMLElement, popup: HTMLElement, host: DOMRect): Rect {
  const visual = window.visualViewport
  const safeTop = frame.offsetTop
  const safeBottom = popup.clientHeight - frame.offsetHeight - safeTop
  const visualTop = visual?.offsetTop ?? 0
  const visualLeft = visual?.offsetLeft ?? 0
  const top = Math.max(safeTop, visualTop)
  const bottom = Math.min(popup.clientHeight - safeBottom, visualTop + (visual?.height || window.innerHeight))
  const left = Math.max(0, visualLeft)
  const right = Math.min(popup.clientWidth, visualLeft + (visual?.width || window.innerWidth))
  return { top: top - host.top, left: left - host.left, width: Math.max(0, right - left), height: Math.max(0, bottom - top) }
}

function PhoneMenuCell({ item, onClose }: { item: MessageActionItem; onClose: () => void }) {
  const { onSelect } = item
  const Icon = phoneActionIcons[item.key] ?? item.icon
  // A fragment, not the plain label: a cell's label wraps to two lines instead of being cut to one (MenuTextLabel).
  return <MenuItem icon={<Icon size={22} />} disabled={item.disabled} danger={item.danger} className="gg-phone-menu-cell" data-testid={`message-action-${item.key}`}
    onClick={onSelect ? () => { onSelect(); onClose() } : undefined}><>{item.label}</></MenuItem>
}

const phoneActionIcons: Partial<Record<string, IconComponent>> = {
  reply: PhoneMessageReply,
  copy: PhoneMessageCopy,
  selectText: PhoneMessageSelectText,
  forward: PhoneMessageForward,
  download: PhoneMessageDownload,
  saveSticker: PhoneMessageSticker,
  delete: PhoneMessageDelete,
}

function renderPhoneMenuRows(items: MessageActionItem[], onClose: () => void) {
  return items.map((item) => {
    const { onSelect } = item
    const Icon = phoneActionIcons[item.key] ?? item.icon
    return <MenuItem key={item.key} icon={<Icon size={22} />} disabled={item.disabled} danger={item.danger} data-testid={`message-action-${item.key}`}
      onClick={onSelect ? () => { onSelect(); onClose() } : undefined}>
      {item.label}
    </MenuItem>
  })
}

type PhoneMenuOrigin = { rect: Rect; radius: string }

function phoneMenuPreviewStyle(layout: (PhoneMenuLayout & { from: number }) | undefined, origin: PhoneMenuOrigin | undefined) {
  const clipped = layout && origin && layout.preview.height < origin.rect.height
  // Preserve the allocated height of the visible strip; scaling it vertically can undo a shallow crop.
  return placePhoneMenuBox(layout?.preview, {
    width: layout?.preview.width,
    height: layout?.preview.height,
    borderRadius: origin?.radius,
    '--lift-from': `${layout?.from ?? 0}px`,
    '--lift-scale': clipped ? `${LIFT_SCALE}, 1` : LIFT_SCALE,
    '--clip-top': `${-(layout?.clipTop ?? 0)}px`,
  } as CSSProperties)
}

function placePhoneMenuBox(box: { top: number; left: number } | undefined, extra?: CSSProperties): CSSProperties {
  return box ? { top: box.top, left: box.left, ...extra } : { top: 0, left: 0, visibility: 'hidden', ...extra }
}
