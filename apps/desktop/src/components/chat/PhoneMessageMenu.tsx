import { Fragment, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { Menu, MenuItem, MenuSeparator, phoneMenuListWidth } from '../ui/Menu'
import { DeferredEmojiQuickPicker } from './messageActionModules'
import type { MessageActionItem } from './messageActionItems'
import { LIFT_SCALE, phoneMenuLayout, type PhoneMenuLayout, type Rect } from './phoneMessageMenuLayout'
import './phoneMessageMenu.css'

/** A long press lifts the selected bubble and opens the shared message actions. */
// Owner 11-05 chose the dimmed backdrop and lifted bubble. Reuse the desktop actions, placed around the bubble because phones have no hover.
export function PhoneMessageMenu({ open, bubble, touchY, mine, items, reactionsDisabled, onReact, onClose }: {
  open: boolean
  bubble: RefObject<HTMLElement | null>
  touchY: number
  mine: boolean
  items: MessageActionItem[]
  reactionsDisabled: boolean
  onReact: (emoji: string) => void
  onClose: () => void
}) {
  const { t } = useTranslation('messaging')
  return <Menu open={open} x={0} y={0} ariaLabel={t('message.actions.more')} onClose={onClose}
    popupClassName="gg-phone-menu" backdropClassName="gg-phone-menu-scrim">
    <PhoneMenuBody bubble={bubble} touchY={touchY} mine={mine} items={items} reactionsDisabled={reactionsDisabled} onReact={onReact} onClose={onClose} />
  </Menu>
}

function PhoneMenuBody({ bubble, touchY, mine, items, reactionsDisabled, onReact, onClose }: Omit<Parameters<typeof PhoneMessageMenu>[0], 'open'>) {
  const [expanded, setExpanded] = useState(false)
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
    copy.style.visibility = 'visible'
    copy.inert = true
    preview.replaceChildren(copy)
    // 真身让位给浮起的那份,收起动画落回原处、浮层卸载时再露出来 —— 看上去就是同一条气泡浮起又落下。
    source.style.visibility = 'hidden'
    return () => { source.style.visibility = '' }
  }, [bubble])

  // Lazy reactions and the expanded picker can change size after the first layout.
  useLayoutEffect(() => {
    const measure = () => {
      const frame = frameRef.current?.getBoundingClientRect()
      const host = frameRef.current?.parentElement?.getBoundingClientRect()
      // offset* 是没变形的尺寸:它们正带着 scale 弹出来,getBoundingClientRect 量到的是缩小的那一帧。
      const size = (el: HTMLElement | null) => ({ width: el?.offsetWidth ?? 0, height: el?.offsetHeight ?? 0 })
      if (!origin.current || !frame || !host) return
      const bubble = { ...origin.current.rect, top: origin.current.rect.top - host.top, left: origin.current.rect.left - host.left }
      const next = phoneMenuLayout({
        bubble, touchY: touchY - host.top, mine,
        // frame 在浮层里按安全区内缩;浮层本身和屏幕一样大,所以安全区在屏幕上的位置 = frame.top - host.top,再换回浮层坐标。
        viewport: { top: frame.top - 2 * host.top, width: frame.width, height: frame.height },
        reactions: size(reactionsRef.current),
        list: size(listRef.current),
      })
      setLayout({ ...next, from: bubble.top + next.clipTop - next.preview.top })
    }
    measure()
    const observer = new ResizeObserver(measure)
    for (const el of [frameRef.current, reactionsRef.current, listRef.current]) if (el) observer.observe(el)
    return () => observer.disconnect()
  }, [expanded, touchY, mine])
  const danger = items.findIndex((item) => item.danger)
  return <>
    <div ref={frameRef} className="gg-phone-menu-frame" aria-hidden />
    <div ref={previewRef} className="gg-phone-menu-preview" aria-hidden onClick={onClose}
      data-clipped-top={(layout?.clipTop ?? 0) > 0 || undefined} data-clipped-bottom={layout && origin.current && layout.clipTop + layout.preview.height < origin.current.rect.height || undefined}
      style={phoneMenuPreviewStyle(layout, origin.current?.radius)} />
    {!reactionsDisabled && (
      <div ref={reactionsRef} className="gg-phone-menu-reactions" data-expanded={expanded || undefined}
        style={placePhoneMenuBox(layout?.reactions, { '--origin': mine ? '100% 100%' : '0 100%' } as CSSProperties)}>
        <DeferredEmojiQuickPicker menu onPick={onReact} onClose={onClose} onExpand={() => setExpanded(true)} />
      </div>
    )}
    {!expanded && (
      <div ref={listRef} className={`gg-phone-menu-list ${phoneMenuListWidth}`} data-testid="message-action-menu"
        style={placePhoneMenuBox(layout?.list, { '--origin': mine ? '100% 0' : '0 0' } as CSSProperties)}>
        {renderPhoneMenuActions(items, danger, onClose)}
      </div>
    )}
  </>
}

function renderPhoneMenuActions(items: MessageActionItem[], danger: number, onClose: () => void) {
  return items.map((item, index) => {
    const { onSelect } = item
    return <Fragment key={item.key}>
      {index === danger && index > 0 && <MenuSeparator />}
      <MenuItem icon={<item.icon size={18} />} disabled={item.disabled} danger={item.danger} data-testid={`message-action-${item.key}`}
        onClick={onSelect ? () => { onSelect(); onClose() } : undefined}>
        {item.label}
      </MenuItem>
    </Fragment>
  })
}

type PhoneMenuOrigin = { rect: Rect; radius: string }

function phoneMenuPreviewStyle(layout: (PhoneMenuLayout & { from: number }) | undefined, borderRadius: string | undefined) {
  return placePhoneMenuBox(layout?.preview, { width: layout?.preview.width, height: layout?.preview.height, borderRadius, '--lift-from': `${layout?.from ?? 0}px`, '--lift-scale': LIFT_SCALE, '--clip-top': `${-(layout?.clipTop ?? 0)}px` } as CSSProperties)
}

function placePhoneMenuBox(box: { top: number; left: number } | undefined, extra?: CSSProperties): CSSProperties {
  return box ? { top: box.top, left: box.left, ...extra } : { top: 0, left: 0, visibility: 'hidden', ...extra }
}
