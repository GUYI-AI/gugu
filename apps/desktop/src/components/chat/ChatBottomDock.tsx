import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { placeIn, surfaceHost } from '@renderer/lib/layout/place-in'
import { composerSlotClass, composerSlotInnerClass } from '@gugu/session-chat-ui/composer-layout'
import { useMobileShell } from '@/hooks/useMobileShell'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { FullViewReplyPill } from '@renderer/features/tabs/full-view-composer'
import { chatLayoutOf } from '@renderer/features/chats/chat-tabs/chat-layouts'
import './phone-chat-dock.css'

/** 底部那一摞的实测高度,挂在它所在的那一栏上;消息流末尾(MessageList)和空态占位都按它让位。 */
const CHAT_DOCK_HEIGHT_VAR = '--chat-dock-h'
const CHAT_DOCK_AVATAR_HEIGHT_VAR = '--chat-dock-avatar-h'

// @@@dock-height-rule — both heights used to be inline vars on the column. Custom properties inherit, so every dock
// resize (a reply chip, a wrapped line) restyled the whole conversation: 12.6k elements, ~100 ms per change.
// They are registered non-inheriting (tokens.css) and set by one rule on the [data-chat-dock-reads] elements only.
// One sheet per document: a conversation in a window of its own (aux-window-host) is drawn in that window's document,
// where a rule in the main window's sheet never applies.
const dockSheets = new WeakMap<Document, CSSStyleSheet>()
function dockRule(doc: Document, column: string): { sheet: CSSStyleSheet; rule: CSSStyleRule } {
  let sheet = dockSheets.get(doc)
  if (!sheet) {
    sheet = doc.head.appendChild(doc.createElement('style')).sheet!
    dockSheets.set(doc, sheet)
  }
  return { sheet, rule: sheet.cssRules[sheet.insertRule(`[data-chat-dock-column="${column}"] [data-chat-dock-reads] {}`, sheet.cssRules.length)] as CSSStyleRule }
}

/**
 * Chat composers use the same slot frame as ACP tasks.
 *
 * 底部那一摞浮在消息流上,自己没有底(owner 10-25「应该是透明的」「用户感受到的这块应该是一个空地」):
 * 消息从运行条那一行、回复条后面滚过去,看得见;要底的只有 pill、回复条、输入框那几张卡自己。
 * 运行条那一行和两侧的空白不接指针,滚轮和点选落到后面的消息流上。
 * 它把自己的高度写成所在那一栏里 [data-chat-dock-reads] 元素的 --chat-dock-h,消息流在最后一条后面让出同样高的一格,滚到底时最后一条落在运行条上面。
 * `above` 是运行条那一行:固定高度,里面有没有 pill 都不改变这一摞的高度,所以运行条出现、消失不改变布局。
 * reserve:没有消息流可让(空态、骨架)时,在列底占一格同高的位置,空态的内容不被盖住。
 * away:这一摞此刻画在别处(块的完整视图里浮在页底的那一格,chatPartSlotKey 'composer');null = 在自己这一栏。
 * 搬过去的是同一个实例(@@@placed-surface):草稿、焦点、正在跑的运行条原样跟着;这一栏的让位高度照旧按它写。
 */
export function ChatBottomDock({ reserve, above, running = false, away, children }: { reserve: boolean; above?: ReactNode; running?: boolean; away?: HTMLElement | null; children: ReactNode }) {
  const mobile = useMobileShell()
  const ref = useRef<HTMLDivElement | null>(null)
  const home = useRef<HTMLDivElement | null>(null)
  const [host] = useState(() => surfaceHost('contents'))
  const columnId = useId()
  const hasAbove = Boolean(above)
  useLayoutEffect(() => placeIn(host, away ?? home.current), [host, away])
  useLayoutEffect(() => () => host.remove(), [host])
  useLayoutEffect(() => {
    const el = ref.current, column = home.current?.parentElement
    if (!el || !column) return
    // The reserved running row stays stable even when empty. Avatars avoid only
    // the cards that are actually present, using this same height observation.
    const input = el.lastElementChild as HTMLElement
    const preview = hasAbove ? el.querySelector<HTMLElement>('[data-running-bar-content]') : null
    column.setAttribute('data-chat-dock-column', columnId)
    const { sheet, rule } = dockRule(el.ownerDocument, columnId)
    // @@@dock-rule-writes - a write to the rule re-matches it against the whole document (a stylesheet change), even with the
    // same value. The dock's width changes in every frame of a sidebar fold and its observer fires each time: write only a
    // changed height, so a fold costs no document-wide pass per frame.
    let written = ''
    const report = () => {
      let top = input.offsetTop
      for (const pill of el.querySelectorAll<HTMLElement>('[data-chat-dock-obstacle]')) {
        let offset = 0
        for (let node: HTMLElement | null = pill; node && node !== el; node = node.offsetParent as HTMLElement | null) offset += node.offsetTop
        top = Math.min(top, offset)
      }
      const height = el.offsetHeight
      if (written === `${height} ${top}`) return
      written = `${height} ${top}`
      rule.style.setProperty(CHAT_DOCK_HEIGHT_VAR, `${height}px`)
      rule.style.setProperty(CHAT_DOCK_AVATAR_HEIGHT_VAR, `${height - top}px`)
    }
    report()
    const observer = new ResizeObserver(report)
    observer.observe(el)
    if (preview) observer.observe(preview)
    return () => { observer.disconnect(); sheet.deleteRule([...sheet.cssRules].indexOf(rule)); column.removeAttribute('data-chat-dock-column') }
  }, [hasAbove, columnId])
  return (
    <>
      {reserve && <div aria-hidden data-chat-dock-reads="" className="h-[var(--chat-dock-h,0px)] shrink-0" />}
      <div ref={home} className="contents" />
      {createPortal(<div ref={ref} data-chat-bottom-dock="" data-running-status={running || undefined} className={`${composerSlotClass} absolute!${mobile ? ' gg-phone-chat-dock' : ''}`}>
        <div className={`${composerSlotInnerClass} pb-0! pointer-events-none!`}>{above}</div>
        <div className={composerSlotInnerClass}>{children}</div>
      </div>, host)}
    </>
  )
}

/**
 * The composer floats over a page in the block's full view (@@@full-view-float), the conversation itself hidden: once someone
 * else's message comes after it went there, one line says the reply is in the conversation, and takes the person back to it.
 * Mounted only while the composer is away, so what it compares against is the last message as it left.
 */
export function AwayReply({ chatId, box, messages, userId }: { chatId: string; box: HTMLElement; messages: readonly MessageItem[]; userId: string | null }) {
  const last = messages.at(-1)
  const [leftAt] = useState(() => last?.id ?? null)
  if (!last || last.id === leftAt || last.sender_user_id === userId) return null
  return <FullViewReplyPill box={box} onClick={() => chatLayoutOf(chatId).setChatToolLayout('split')} />
}
