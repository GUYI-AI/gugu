import { useLayoutEffect, useState } from 'react'
import { readPanelToggle } from '../../lib/panelToggles'
import { isElementVisible } from '@/lib/elementVisibility'

/**
 * 每一步指着的真实入口;「下一步」始终可用。
 * 「创建智能体」「按项目建群」「对话」三步在任务页的侧栏里(#2548 一张表),其余几步在侧栏底部我的头像菜单里(界面减法 #51)。
 */
export type Target = { element: HTMLElement; getRect?: () => DOMRect; reach?: HTMLElement | null }

/** The spotlight's ring stands this far outside its target. */
export const PAD = 2
export type TourPlacement = { side: 'right' | 'left' | 'top' | 'bottom'; align: 'start' | 'center' | 'end' }
/** The card clears the spotlight's ring (PAD) and lines up with its edge. */
export function placed({ side, align }: TourPlacement = { side: 'right', align: 'start' }) {
  return { side, align, sideOffset: PAD + 12, alignOffset: align === 'center' ? 0 : -PAD }
}

export const visible = (el: Element | null): el is HTMLElement => {
  if (!(el instanceof HTMLElement)) return false
  const box = el.getBoundingClientRect()
  return box.width > 0 && box.height > 0 && box.right > 0 && box.bottom > 0 && box.left < window.innerWidth && box.top < window.innerHeight
    && isElementVisible(el, { opacity: true })
}
/** The task page's one-list sidebar (left-sidebar). */
export const SIDEBAR = '[data-region="left-sidebar"]'
const RESIZE_EDGE = '[data-sidebar-resize-handle]'

export function findInterfaceTourTarget(step: 'interfaceChats' | 'interfaceResize' | 'interfaceAvatar'): Target | null {
  const sidebar = document.querySelector(SIDEBAR)
  if (!visible(sidebar)) return null
  const element = step === 'interfaceResize'
    ? sidebar.closest('[data-workspace-shell]')?.querySelector(RESIZE_EDGE)
    : step === 'interfaceChats'
      ? [...sidebar.querySelectorAll('[data-region="sidebar-scroll"] [data-chat-row][data-chat-kind="group"]')].find(visible) ?? sidebar.querySelector('[data-region="sidebar-scroll"]')
      : sidebar.querySelector('[data-testid="me-menu-trigger"]')
  if (!element || !visible(element)) return null
  return step === 'interfaceResize' ? { element, reach: element, getRect: () => {
    const { x, y, width, height } = element.getBoundingClientRect()
    return new DOMRect(x + width / 2 - 7, y, 14, height)
  } } : { element }
}

export function openTourSidebar() {
  const list = readPanelToggle('list:sessions')
  if (list && !list.open) list.toggle()
}

type Measurement<T extends Target> = { key: string; target: T | null; rect: DOMRect | null }
/**
 * 一步指着的元素和它此刻的框。`find` 界面一变就重找(弹窗开合、侧栏展开、淡入淡出结束),目标换了或挪了,高亮、卡片、箭头在同一帧里跟上
 * (规范 2.3)。`pending` 为真时找不到先不算「没有」(还在出来的路上)。`key` 换了就是另一步,从头量。
 */
export function useElementTarget<T extends Target>(key: string, find: () => T | null, options: { pending?: () => boolean } = {}): { target: T | null; rect: DOMRect | null; measured: boolean } {
  const [measurement, setMeasurement] = useState<Measurement<T> | null>(null)
  useLayoutEffect(() => {
    let frame = 0
    let observed: HTMLElement | null = null
    const resize = new ResizeObserver(() => schedule())
    const measure = () => {
      frame = 0
      const next = find()
      if (!next && options.pending?.()) { schedule(); return }
      if (next?.element !== observed) {
        if (observed) resize.unobserve(observed)
        observed = next?.element ?? null
        if (observed) {
          resize.observe(observed)
          observed.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
        }
      }
      const box = next?.getRect?.() ?? next?.element.getBoundingClientRect() ?? null
      setMeasurement((current) => {
        const sameTarget = current?.target?.element === next?.element
        const previous = current?.rect
        const sameBox = previous === box || (previous && box && previous.x === box.x && previous.y === box.y && previous.width === box.width && previous.height === box.height)
        return current?.key === key && sameTarget && sameBox ? current : { key, target: next, rect: box }
      })
    }
    const schedule = () => { if (!frame) frame = requestAnimationFrame(measure) }
    const mutations = new MutationObserver(schedule)
    mutations.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'data-starting-style', 'data-ending-style'] })
    window.addEventListener('resize', schedule)
    document.addEventListener('scroll', schedule, true)
    // A menu fading in ends its opacity transition with no mutation: measured mid-fade it was not visible yet.
    document.addEventListener('transitionend', schedule, true)
    document.addEventListener('animationend', schedule, true)
    // Allow the messages controller one render frame before settling an absent target.
    if (find()) measure()
    else schedule()
    return () => {
      if (frame) cancelAnimationFrame(frame)
      resize.disconnect()
      mutations.disconnect()
      window.removeEventListener('resize', schedule)
      document.removeEventListener('scroll', schedule, true)
      document.removeEventListener('transitionend', schedule, true)
      document.removeEventListener('animationend', schedule, true)
    }
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps -- `find` and `options` belong to `key`: a new key is the only new target
  return measurement?.key === key
    ? { target: measurement.target, rect: measurement.rect, measured: true }
    : { target: null, rect: null, measured: false }
}
