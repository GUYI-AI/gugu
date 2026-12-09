import { useLayoutEffect, useState } from 'react'
import { TOUR_STEPS, type TourStepId } from '../../lib/productTour'
import { readPanelToggle } from '../../lib/panelToggles'
import { isElementVisible } from '@/lib/elementVisibility'
import { readMobileShell } from '@/hooks/useMobileShell'
import { AUTOMATION_TEST_IDS } from '@/lib/automationDom'

/**
 * 每一步指着的真实入口;「下一步」始终可用。
 * 「创建智能体」「按项目建群」「对话」三步在任务页的侧栏里(#2548 一张表),其余几步在侧栏底部我的头像菜单里(界面减法 #51)。
 */
export type Target = { element: HTMLElement; getRect?: () => DOMRect }

/** The spotlight's ring stands this far outside its target. */
export const PAD = 4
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
const usesSessionList = (step: TourStepId) => step === 'tasks' || step === 'group' || step === 'chats'
const RESIZE_EDGE = '[data-sidebar-resize-handle]'
const OPEN_MENU_ENTRIES: Partial<Record<TourStepId, string>> = {
  group: '[data-testid="sidebar-create-create-group"]',
  contacts: `[data-testid="${AUTOMATION_TEST_IDS.sidebarContactsNav}"]`,
  apps: `[data-testid="${AUTOMATION_TEST_IDS.sidebarAppsNav}"]`,
  assistant: '[data-dock-app="gugu-assistant"] button',
  settings: `[data-testid="${AUTOMATION_TEST_IDS.sidebarSettingsNav}"]`,
}

function findTarget(step: TourStepId): Target | null {
  if (usesSessionList(step) && readPanelToggle('list:sessions')?.open === false) return null
  // When a guided control opens a menu, the real next action takes over the spotlight.
  const selector = OPEN_MENU_ENTRIES[step]
  const menuEntry = selector ? document.querySelector(selector) : null
  if (visible(menuEntry)) return { element: menuEntry }
  if (step === 'resizeSidebar') {
    if (readMobileShell()) return null
    const sidebar = document.querySelector(SIDEBAR)
    if (!visible(sidebar) || readPanelToggle('list:sessions')?.open === false) return null
    const edge = sidebar.closest('[data-workspace-shell]')?.querySelector(RESIZE_EDGE) ?? null
    return visible(edge) ? { element: edge } : null
  }
  if (step === 'tasks' || step === 'group') {
    // 第 1 步是「创建智能体」;第 2 步只挖出它旁边的「+」(新建群聊在它的菜单里)。
    const entry = document.querySelector(`${SIDEBAR} [data-testid="${step === 'tasks' ? 'sidebar-create-agent' : 'sidebar-create-menu'}"]`)
    return visible(entry) ? { element: entry } : null
  }
  if (step === 'chats') {
    // The one list itself: its scroller holds every row (the conversations the shell draws into the list's slot, then the
    // project rows after them) and is the column on screen. ❌ The slot alone: it leaves out those project rows, is a
    // sliver on a new account and runs past the window on a long list. ❌ The 「对话」 header: it is going away.
    const list = document.querySelector(`${SIDEBAR} [data-region="sidebar-scroll"]`)
    return visible(list) ? { element: list } : null
  }
  // 界面减法 #51: 联系人, 市场, the assistant and 设置 are in my menu, behind my avatar at the sidebar's foot.
  const me = document.querySelector(`${SIDEBAR} [data-testid="me-menu-trigger"]`)
  return visible(me) ? { element: me } : null
}

/** 这一刻界面上找得到的步骤;找不到的那一步不出现,N 跟着少(规范 2.3)。「创建智能体」「对话」在「消息」里,能打开就算有。 */
export function availableTourSteps(): TourStepId[] {
  // 收起的侧栏只剩一列头像,创建智能体和这一列的字都不在。先用原有控制器展开,不能指着收起时的样子。
  const resizeShown = !!findTarget('resizeSidebar')
  openSessionList()
  const sidebarShown = visible(document.querySelector(SIDEBAR))
  return TOUR_STEPS.filter((step) => step === 'resizeSidebar' ? resizeShown : (usesSessionList(step) && sidebarShown) || !!findTarget(step))
}

/** Bring the sidebar the step points into on screen: a collapsed sidebar is unfolded by its own controller. */
function openSessionList() {
  const list = readPanelToggle('list:sessions')
  if (list && !list.open) list.toggle()
}

/**
 * The sidebar is unfolding: open, but its open/close progress has not reached 1. Its entries come in over the second half
 * (创建智能体 starts 0 wide and transparent, its opacity written each frame by the sidebar: below 1 until the progress is),
 * so one missing now is not absent yet: a tour started from the collapsed sidebar waits for it.
 */
function sidebarUnfolding(): boolean {
  if (readPanelToggle('list:sessions')?.open !== true) return false
  const opacity = document.querySelector(SIDEBAR)?.querySelector<HTMLElement>('[data-testid="sidebar-create-agent"]')?.style.opacity
  return opacity !== undefined && Number.parseFloat(opacity) < 1
}

type Measurement<T extends Target> = { key: string; target: T | null; rect: DOMRect | null }
/**
 * 一步指着的元素和它此刻的框。`find` 界面一变就重找(弹窗开合、侧栏展开、淡入淡出结束),目标换了或挪了,高亮、卡片、箭头在同一帧里跟上
 * (规范 2.3)。`pending` 为真时找不到先不算「没有」(还在出来的路上)。`key` 换了就是另一步,从头量。
 */
export function useElementTarget<T extends Target>(key: string, find: () => T | null, options: { prepare?: () => void; pending?: () => boolean } = {}): { target: T | null; rect: DOMRect | null; measured: boolean } {
  const [measurement, setMeasurement] = useState<Measurement<T> | null>(null)
  useLayoutEffect(() => {
    options.prepare?.()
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

export function useTourTarget(step: TourStepId): { target: Target | null; rect: DOMRect | null; measured: boolean } {
  return useElementTarget(step, () => findTarget(step), {
    prepare: () => { if (usesSessionList(step) && !findTarget(step)) openSessionList() },
    pending: () => usesSessionList(step) && sidebarUnfolding(),
  })
}
