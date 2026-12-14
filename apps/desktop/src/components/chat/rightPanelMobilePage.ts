import type { CSSProperties } from 'react'

// 手机上这一槽位是一整页(#6418 会话/群设置先这么做):盖住会话页头(否则叠出两个页头 / 两个返回),顶边让开安全区
// (同 MainLayout)。成员、公告、工作区、历史同一个外壳(RightPanel);里面的面板不定宽,撑满这一页。
// The page ends where the keyboard begins (@@@phone-keyboard-inset): an App's editor keeps its caret above it. Its height
// comes from the viewport, not a bottom edge: while the chat page under it slides it holds a transform and becomes this
// page's containing block, already ending at the keyboard; a `bottom` inset would take the keyboard off twice.
export const rightPanelMobilePageStyle: CSSProperties = {
  position: 'fixed', right: 0, top: 'env(safe-area-inset-top)', width: '100%',
  height: 'calc(100dvh - var(--phone-keyboard-inset, 0px) - env(safe-area-inset-top))',
  background: 'var(--bg)', zIndex: 'var(--z-modal)', display: 'flex', flexDirection: 'column', overflow: 'hidden',
}
