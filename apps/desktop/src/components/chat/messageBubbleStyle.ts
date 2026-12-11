import type { CSSProperties } from 'react'
import { MESSAGE_BUBBLE_LAYOUT as layout } from '@gugu/core/shared/ui/messageBubbleLayout'
export { usePhoneTextBubble } from './use-phone-text-bubble'

// @@@bubble-style 消息气泡的视觉样式构造,从 MessageBubble 抽出(纯函数:只依赖 自己/悄悄话/移动端 三布尔)。
// 抽出动机:MessageBubble 是 CI 冻结的 god file(ci.yml 行数不许增长),#2242 的容器约束修复要往里加代码,
// 顺手把这段自足的样式搬出来给它让出行数——同时让「气泡长啥样」和「气泡怎么排版/约束」各自成块、更好读。
// maxWidth:100cqw 是 #2242 的关键:配合 message-bubble-column 的 container-type:inline-size,给 fit-content
// 气泡一个**确定长度**的封顶(百分比 max-width 在 shrink-to-fit 链里会被内在尺寸计算忽略),超宽块公式因此
// 在气泡内横滚而非撑破越出。
export function buildBubbleStyle(
  isMine: boolean,
  isWhisper: boolean,
  compactMobile: boolean,
  joinedPrev = false,
  bubbleless = false,
): CSSProperties {
  // 照 Telegram:离头像远的一侧两角都是大圆角;靠头像一侧,上角在挨着同组上一条时收小,下角总是小的 ——
  // 组里中间几条挨着下一条,组尾那条由尾巴(messageBubbleChrome.css 的 [data-bubble-tail])盖住这个角。
  const big = 'var(--radius-bubble)', joined = 'var(--radius-bubble-joined)'
  const top = joinedPrev ? joined : big
  const borderRadius = isMine ? `${big} ${top} ${joined} ${big}` : `${top} ${big} ${big} ${joined}`
  return {
    position: 'relative', // 右下角的时间(BubbleTime inline)钉在气泡自己身上
    width: 'var(--gg-phone-fitted-width, var(--gg-message-bubble-width, fit-content))',
    // 桌面上同一行里给按钮条留着一格(MessageActionBar.tsx @@@message-actions),气泡最宽让出它,窄窗口里也不被压扁。
    maxWidth: 'calc(100cqw - var(--gg-msg-actions-w, 0px))',
    minWidth: '44px',
    // The signed phone bubble is 6×10 at Standard; apply the user's density on both layouts.
    padding: `calc(${compactMobile ? 6 : 8}px + var(--message-density-padding, 0px)) calc(${compactMobile ? layout.bubblePadX.phone : layout.bubblePadX.desktop}px + var(--message-density-padding, 0px))`,
    // #7333 桌面气泡正文是「消息与长段正文」那一档(16/24);手机 15/20,一屏多放几行(≥ #1787 的移动 14 下限)。
    fontSize: compactMobile ? 'var(--font-prose-phone)' : 'var(--font-prose)',
    lineHeight: compactMobile ? 'var(--lh-prose-phone)' : 'var(--lh-prose)',
    wordBreak: 'break-word',
    overflowWrap: 'break-word',
    whiteSpace: 'pre-wrap',
    // A phone's long-press on a bubble is the message menu; its 「选择文本」 is where text is picked.
    ...(compactMobile
      ? { userSelect: 'none', WebkitUserSelect: 'none', WebkitTouchCallout: 'none' }
      : {}),
    // @@@bubble-style - 无边框的纯灰填充;own 深一档 / other 浅一档(#7333 起都是纯灰)。圆角见上。
    background: isMine ? 'var(--bubble-own)' : 'var(--bubble-agent)',
    // A fill inside my bubble (a picture still loading, an album tile) is mixed from the bubble's own text, not the
    // page's --muted: in dark my bubble and --muted are one grey (#2902), so a placeholder would vanish into it.
    ...(isMine && !isWhisper ? { '--muted': 'color-mix(in oklab, currentColor 10%, transparent)' } : {}),
    borderRadius,
    // @@@whisper (#820) — whisper 气泡: 背景 var(--muted) + 文字 var(--muted-fg)（SSOT `.whisper .bub` L134）。
    // @@@933-mopup 补 color:--muted-fg(SSOT 有、原缺)。虚线边框/opacity 是 gugu 自加(SSOT 无,见 PR flag),本轮暂留。
    ...(isWhisper
      ? {
          background: 'var(--muted)',
          color: 'var(--muted-fg)',
          border: '1px dashed var(--border-subtle)',
          opacity: 0.92,
        }
      : {}),
    ...(bubbleless ? { background: 'transparent', border: 0, opacity: 1, padding: 0 } : {}),
  }
}

/**
 * Where a message of mine shows its one status mark (@@@1460: sending ring, then read-receipt ring, never both): just
 * left of the bubble, out of the bubble row's flow. A mark in flow takes width from a bubble that fills its column (a
 * picture album on a phone), and that width comes back when the mark changes, so the bubble would grow under the reader.
 * On a phone the slot keeps a 44px touch area. Beside a sticker's time it is centred on that 16px line instead.
 */
export function messageStatusSlot(compactMobile: boolean, besideTime = false): CSSProperties {
  return {
    width: compactMobile ? 'var(--msg-avatar-gutter-touch)' : 15, height: compactMobile ? 'var(--msg-avatar-gutter-touch)' : 15,
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
    position: 'absolute', right: '100%', bottom: compactMobile ? (besideTime ? -14 : -6) : 0, marginRight: compactMobile ? -10 : 4, zIndex: 1,
  }
}
