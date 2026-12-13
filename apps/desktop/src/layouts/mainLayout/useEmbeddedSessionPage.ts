import { useEffect, useLayoutEffect, useRef } from 'react'
import { reaction } from 'mobx'
import type { SidebarTab } from '@gugu/core/shared/enums/sidebarTabModels'
import { prewarmEmdashAssets } from '../../components/sessionpage/EmdashSessionFrame'
import { sessionPeek } from '../../session/renderer/app/session-peek'
import { pageModalOpen } from '../../session/renderer/app/page-modal'

/** The one persistent session-page instance: its two slots, the overlay that covers the current one, and what it renders. */
export function useEmbeddedSessionPage({ sessionHostAvailable, mobile, activeTab, setActiveTab, screenTab, showCreateSurface, showSessionCreate, phoneChatShown }: {
  sessionHostAvailable: boolean
  mobile: boolean
  activeTab: SidebarTab
  setActiveTab: (tab: SidebarTab) => void
  screenTab: SidebarTab
  showCreateSurface: boolean
  showSessionCreate: boolean
  phoneChatShown: boolean
}) {
  const sessionSlotRef = useRef<HTMLDivElement>(null)
  const composerSlotRef = useRef<HTMLDivElement>(null)
  const emdashFrameHomeRef = useRef<HTMLDivElement>(null)

  // Prewarm the embedded renderer so reaching a surface that needs it feels native. The gate is the
  // build target (sessionHost capability), not the shell width — the desktop Electron window never
  // becomes a mobile shell (#3566), and the mobile web/Capacitor shells reach the same session-page surface
  // (#2525 移动端全屏创建页) through the headless task host, so it must not be starved of the fetch it
  // is about to need.
  useEffect(() => {
    if (sessionHostAvailable) prewarmEmdashAssets()
  }, [sessionHostAvailable])
  // 任务 tab 在移动壳下**换一张页**,不是没有:手机端渲染「看管 agent」(机器 → 会话 → 时间线),
  // 桌面端才是会话页 Workspace(IDE 面)。owner 2026-09-05 拍板:手机端要有会话页入口,
  // 且会话页下面按设备分、能跳不同设备 —— 这推翻了 #1787「移动 tab 无任务入口」那一条。
  // ⚠️ `!sessionHostAvailable` 那一半**必须留**:桌面没有会话页宿主时 'tasks' 是一张空页;
  // 但移动端的看管页不吃会话页宿主(它走设备 RPC 问别的机器),所以不再因 mobile 拨走。
  useEffect(() => {
    if (!mobile && !sessionHostAvailable && activeTab === 'tasks') setActiveTab('chats')
  }, [setActiveTab, mobile, activeTab, sessionHostAvailable])
  // 会话页常驻隐藏时,通知会话页卸下 document 级快捷键(⌘K 等会开出隐形弹层抢焦点)。
  // 布尔镜像兜会话页 bundle 尚未加载完的窗口期(embedded 启动时读取)。同一份会话页实例现在也
  // 承载对话页的创建草稿态(#2549),草稿态时它同样是可见/可交互的,不能被判「隐藏」。
  useEffect(() => {
    const visible = screenTab === 'tasks' || showCreateSurface
    const w = window as unknown as {
      __EMDASH_SET_VISIBLE__?: (v: boolean) => void
      __EMDASH_EMBED_VISIBLE__?: boolean
    }
    w.__EMDASH_EMBED_VISIBLE__ = visible
    w.__EMDASH_SET_VISIBLE__?.(visible)
  }, [screenTab, showCreateSurface])

  // #2549 — the ONE persistent session-page instance (EmdashSessionFrame, mounted once below at a JSX
  // position that NEVER changes) must appear either in the 任务-tab slot or the 对话-draft slot.
  // Two approaches were tried against a REAL streaming Claude Code session and rejected before this
  // one, in order:
  //   1. ReactDOM.createPortal with a changing container — unmounts/remounts the whole subtree on
  //      every target change (isolated repro), which would cold-boot the 14MB session-page instance
  //      (owner-measured ~30s) on every switch.
  //   2. Raw `dest.appendChild(frame)` in a useLayoutEffect, frame left at a stable JSX position —
  //      survived an isolated repro (including 40 forced unrelated parent re-renders), but CRASHED
  //      the real app: switching tabs mounts/unmounts SIBLING blocks ({activeTab==='chats' && …}),
  //      and React's commitPlacement inserts them via insertBefore(newSibling, referenceNode) where
  //      referenceNode is the frame wrapper's fiber-recorded DOM position — which the appendChild
  //      had silently moved elsewhere, so the reference goes stale and React throws
  //      "Failed to execute 'insertBefore': the node before which the new node is to be inserted is
  //      not a child of this node" the next time ANY sibling of the frame's ORIGINAL position
  //      mounts/unmounts, even if unrelated to the reparent target.
  // The frame's DOM node must therefore never move at all. Instead it's a position:fixed overlay
  // (base position:fixed;top:0;left:0;width:0;height:0 set in JSX so it's out of flow from the
  // first paint — no flash) that this effect sizes/positions to exactly cover whichever slot
  // (sessionSlotRef/composerSlotRef) is current, via getBoundingClientRect(). A hidden slot (display:
  // none, e.g. sessionSlotRef while on another tab) has a zero rect: the overlay keeps its last box and is
  // hidden the retained-surface way (content-visibility + scale(0)), so its scroll offsets survive. ResizeObserver + window resize + an explicit
  // activeTab dependency keep the rect in sync (activeTab: same commit as the tab switch, #6753).
  // 移动 shell 走同一套:全屏创建页的正文区就是 composerSlotRef 指的那个槽(两个 shell 的槽互斥
  // 渲染,共用一个 ref),量到的 rect 只是变成了整屏 —— ❌ 不为移动端另开一条定位分支。
  useLayoutEffect(() => {
    if (!sessionHostAvailable) return
    const frame = emdashFrameHomeRef.current
    const dest = showCreateSurface ? composerSlotRef.current : sessionSlotRef.current
    if (!frame || !dest) return
    let shown = false
    const syncRect = () => {
      const rect = dest.getBoundingClientRect()
      frame.dataset.emdashSlot = dest === sessionSlotRef.current ? 'task' : 'composer'
      shown = rect.width > 0 && rect.height > 0
      // A hidden slot measures 0×0; the frame keeps its last drawn box instead (lib/retainedSurface.ts): shrunk to
      // nothing, every scroller in the page is clamped to 0 and every ResizeObserver fires, as with display:none.
      if (shown) {
        frame.style.top = `${rect.top}px`
        frame.style.left = `${rect.left}px`
        frame.style.width = `${rect.width}px`
        frame.style.height = `${rect.height}px`
      }
      hide()
    }
    // Hidden, the frame's page is skipped (content-visibility): not drawn, clickable, focusable, findable or intersecting,
    // so its animations stop too. ❌ An inherited property (visibility, pointer-events, inert, a custom property) toggled
    // on the frame restyles every element of the page: 158–168 ms at 1000 chat rows on mac1, paid on each switch to and
    // from Messages, ~2 ms this way. `pointer-events` was toggled here until 2026-11: every switch re-styled the page
    // (9136 elements of a 7.5k-node page each way). It bought nothing: skipped content takes no clicks, the frame's own
    // box is scaled to nothing, and while a page is peeked everything else is `visibility: hidden`.
    // A session opened beside an App in a chat's side panel (G1) is the frame's page, drawn over that panel: while the
    // frame is hidden (the chats tab) and holds one, the page stays and only the rest hides (visibility; the peeked page
    // says visible for itself), and the frame sits above the panels (z-float), not under them.
    const hide = () => {
      const peek = !shown && sessionPeek.current !== null
      frame.style.contentVisibility = shown || peek ? 'visible' : 'hidden'
      // Skipped, the page still hands its titlebar's app-region rects to the window: collapse them (lib/retainedSurface.ts).
      frame.style.transform = shown || peek ? '' : 'scale(0)'
      frame.style.visibility = peek ? 'hidden' : 'visible'
      // A view shown as a modal (@@@page-modal: App 市场, an App's page) is above the whole shell as Settings is, notices
      // included: the frame it is drawn in rises to that layer while it is open.
      frame.style.zIndex = peek ? 'calc(var(--z-float) + 1)' : shown && pageModalOpen.get() ? 'var(--z-settings)' : '5'
    }
    syncRect()
    const ro = new ResizeObserver(syncRect)
    ro.observe(dest)
    window.addEventListener('resize', syncRect)
    const offPeek = reaction(() => sessionPeek.current !== null, hide)
    const offModal = reaction(() => pageModalOpen.get(), hide)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', syncRect)
      offPeek()
      offModal()
    }
  }, [showCreateSurface, mobile, phoneChatShown, sessionHostAvailable, activeTab])

  // Which root the ONE session-page instance renders internally — 'session-create' while the create page is open,
  // else the normal session-page Workspace. Independent of the reparent effect above (that moves WHERE
  // the frame's DOM sits; this decides WHAT it renders), mirrors the existing __EMDASH_SET_VISIBLE__
  // seed-then-set pattern for the bundle-not-yet-loaded window.
  useEffect(() => {
    if (!sessionHostAvailable) return
    const w = window as unknown as {
      __EMDASH_SET_EMBED_VIEW__?: (v: 'workspace' | 'session-create') => void
      __EMDASH_EMBED_VIEW__?: 'workspace' | 'session-create'
    }
    const view = showSessionCreate ? 'session-create' : 'workspace'
    w.__EMDASH_EMBED_VIEW__ = view
    w.__EMDASH_SET_EMBED_VIEW__?.(view)
  }, [showSessionCreate, sessionHostAvailable])
  return { sessionSlotRef, composerSlotRef, emdashFrameHomeRef }
}
