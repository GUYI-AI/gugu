import type { CSSProperties } from 'react'

// 手机上这一槽位是一整页(#6418 会话/群设置先这么做):盖住会话页头(否则叠出两个页头 / 两个返回),顶边让开安全区
// (同 MainLayout)。成员、公告、工作区、历史同一个外壳(RightPanel);里面的面板不定宽,撑满这一页。
// The page ends where the keyboard begins (@@@phone-keyboard-inset): an App's editor keeps its caret above it. It is placed
// in screen terms whatever box it is fixed to: while the chat page under it slides, that page's transform makes it the
// containing block, already below the safe area and ending at the keyboard, and the page says where it starts
// (@@@fixed-origin). A `bottom` inset, or a top from the screen's edge, would count the keyboard or the safe area twice.
export const rightPanelMobilePageStyle: CSSProperties = {
  position: 'fixed', right: 0, top: 'calc(env(safe-area-inset-top) - var(--phone-fixed-origin, 0px))', width: '100%',
  height: 'calc(100dvh - var(--phone-keyboard-inset, 0px) - env(safe-area-inset-top))',
  background: 'var(--bg)', zIndex: 'var(--z-modal)', display: 'flex', flexDirection: 'column', overflow: 'hidden',
}
