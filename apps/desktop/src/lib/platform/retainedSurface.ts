import { createContext, createElement, useContext, useLayoutEffect, useRef, type CSSProperties, type ReactNode, type RefObject } from 'react'

// #6158 「常驻但隐藏」的面(切到别的 tab、别的会话、别的预览时用):布局原样保留,只是不画、不可点、不可聚焦、find 找不到。
// content-visibility:hidden 一项全给:被跳过的子树不绘制、不进 tab 序与无障碍树、不接点击、不被 find 命中,
//   IntersectionObserver 判它不相交(「看见即已读」跟着停),checkVisibility() 为 false;
//   里面的动效靠 CSS 停不了(被跳过的子树不重算样式),藏起的那一刻按播放速率停住(@gugu/session-shared/animation-visibility
//   的 @@@hidden-surface-hold,看行内 style 的 content-visibility),露出来再接回共用节拍。
//   后代也改不回来。它不继承 ⇒ 切换时不重算子树样式。
// ❌ visibility:hidden / inert 这类可继承的开关:每切一次整面每个元素重算样式(联系人页 7482 个元素一次 12.7–16.3 ms,
//   会话页 1000 行会话 158–168 ms);visibility 还能被后代写 visible 改回,在藏起来的面里照画。
// ❌ display:none —— 它会销毁布局盒:消息列表的滚动位置清零、量出来的可用宽成 0、
//   每个 ResizeObserver 都抖一遍,切回时等于半次重挂。
// absolute + inset:0:不占同级 flex 位置,尺寸仍与可见时一致(父容器要 position:relative 当 containing block)。
//   已经自己定位的层(分栏格子、预览层)把自己的位置铺在它后面:`{ ...RETAINED_SURFACE_HIDDEN_STYLE, ...placement }`。
//   四条边分开写,❌ inset 简写:铺上 placement 的 top/left 后,显示时 React 只摘掉 inset,这一下把没变的 top/left 也清了,贴锚点的层塌成 0×0。
// pointer-events:none:被跳过的只是内容,面自己的盒子还在原位,不能挡住同一位置正在显示的那一面。
// transform:scale(0):窗口拖拽区(-webkit-app-region)不认 content-visibility —— Blink 收集拖拽区时走整棵 layout 树、
//   只看元素自己的 visibility,被跳过的子树又不重算样式,于是藏着的面按上次的布局照样交出它顶栏的 drag / no-drag 矩形,
//   DOM 序靠后就盖掉正在显示那一面的 no-drag:页签、群头按钮点不动(OS 吃掉点击,elementFromPoint 看不出)。
//   矩形按祖先的 transform 换算,scale(0) 把它们压成 0 面积;transform 不继承,不重算子树,也不动布局盒与 ResizeObserver。
export const RETAINED_SURFACE_HIDDEN_STYLE: CSSProperties = { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, contentVisibility: 'hidden', pointerEvents: 'none', transform: 'scale(0)' }

/**
 * The hidden style for a surface whose area can change size while it is hidden (`area`: the element the surface is laid out in).
 * The hidden surface keeps the size it last had on screen, as the area's own observer delivered it while `shown` (no layout
 * read): laid out once at another size while hidden, its rows reflow, and a list at its end has its scroll position clamped
 * that no observer sees (no ResizeObserver delivery reaches a skipped subtree) — shown again at its old size, it is left above
 * its end. (The session page's screen: leaving a group folds the group's inner column in the frame the screen is hidden, and
 * the area it is laid out in grows wider and taller.)
 */
export function useRetainedHiddenStyle(area: RefObject<HTMLElement | null>, shown: boolean): CSSProperties {
  const shownRef = useRef(shown)
  shownRef.current = shown
  const size = useRef<{ width: number; height: number } | null>(null)
  useLayoutEffect(() => {
    const element = area.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => { if (entry && shownRef.current) size.current = { width: entry.contentRect.width, height: entry.contentRect.height } })
    observer.observe(element)
    return () => observer.disconnect()
  }, [area])
  return size.current === null ? RETAINED_SURFACE_HIDDEN_STYLE : { ...RETAINED_SURFACE_HIDDEN_STYLE, right: 'auto', bottom: 'auto', ...size.current }
}

// 「在不在屏上」只有这一个答案:保留面藏起来时它为 false,里面的东西据此挂起(不跑计时器、不画动效),重新显示时一次补齐。
// 嵌套的保留面(会话页框架 → 屏上的一页 → 页签层)各自只说自己藏没藏,`SurfaceShown` 和外层相与,所以里面读到的总是「真的在屏上」。
// 一个单独的窗是它自己的屏:那里直接给 `SurfaceShownContext.Provider value`,不与主窗相与。
export const SurfaceShownContext = createContext(true)

export function SurfaceShown({ shown, children }: { shown: boolean; children?: ReactNode }) {
  return createElement(SurfaceShownContext.Provider, { value: useContext(SurfaceShownContext) && shown }, children)
}
