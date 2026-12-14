import { useEffect, useState, type RefObject } from 'react'
import type { ListLanding } from '../flowList'
import { observeRowPlacement, type RowPlacement } from '@/components/chat/messageSeen'

// 不传落点时的缺省:最新一条。getMessages 返回的是时间正序 ⇒ 不写这一行,打开一条聊过几十句的线会停在最早那一句。
export const OPEN_AT_LATEST: ListLanding = { index: 'LAST', align: 'end' }

/**
 * 这次挂载列表落在哪(#6595):有读到一半的位置 ⇒ 直接落在那一行(锚点 + 离视口顶的偏移),在第一次绘制之前放好;
 * 没有 ⇒ 最新一条;锚点还没载进窗口 ⇒ null(先按最新处放但整块藏着;锚点那段换进窗口时整列表重挂,那次就落在锚点)。
 */
export function restoreLanding(saved: { messageId: string; offset: number } | null, messageIds: ReadonlyArray<string>): ListLanding | null {
  if (!saved) return OPEN_AT_LATEST
  const index = messageIds.indexOf(saved.messageId)
  return index < 0 ? null : { index, align: 'start', offset: -saved.offset }
}

/** 行没挂上时它在哪:和已挂上的第一行比序号(aria-posinset = 数据下标 + 1);index -1 = 比窗口最早一条还早。 */
function absentPlacement(scroller: HTMLElement, index: number): RowPlacement {
  const first = scroller.querySelector<HTMLElement>('[data-msg-id]')
  return index < 0 || (first !== null && index + 1 < Number(first.getAttribute('aria-posinset'))) ? 'above' : 'below'
}

/**
 * 盯住一行:它在视口上方时为 true;露出来过一次(不论是滚过来的还是落点/内容变化让它露出来的)之后恒为 false(#6530 微信式「↑ 新消息」)。
 * index = 行在数据里的下标,-1 = 比窗口最早一条还早;null = 还判不了(行还没进窗口)。enabled = 列表已落位显形。
 * resetKey = 列表换滚动容器的那把钥匙(同 useFlowList):换了就改听新容器,否则盯着的是已经卸掉的旧容器,行滚进来也判不到。
 */
export function useRowAboveViewport(scrollerRef: RefObject<HTMLElement | null>, resetKey: string | number | undefined, messageId: string | undefined, index: number | null, enabled: boolean, onSeen?: () => void): boolean {
  const [state, setState] = useState<{ id?: string; above: boolean; seen: boolean }>({ above: false, seen: false })
  const seen = state.id === messageId && state.seen
  useEffect(() => {
    const scroller = scrollerRef.current
    if (!scroller || !messageId || index === null || !enabled || seen) return
    const row = () => Array.from(scroller.querySelectorAll<HTMLElement>('[data-msg-id]')).find((element) => element.dataset.msgId === messageId) ?? null
    return observeRowPlacement(scroller, row, () => absentPlacement(scroller, index), (where) => {
      // Any of it on screen is not above any more: the pill ends as the reader can see where the new messages start.
      const visible = where === 'shown' || where === 'seen'
      setState((s) => (s.id === messageId && (s.seen || (s.above === (where === 'above') && !visible)) ? s
        : { id: messageId, above: where === 'above', seen: visible }))
      if (visible) onSeen?.()
    })
  }, [scrollerRef, resetKey, messageId, index, enabled, seen, onSeen])
  return state.id === messageId && state.above && !seen
}
