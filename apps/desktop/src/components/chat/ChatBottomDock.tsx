import { Capacitor } from '@capacitor/core'
import { useCallback, useContext, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { readsKeyboardInset } from '@gugu/session-ui/react/primitives'
import { composerSlotClass, composerSlotInnerClass } from '@gugu/session-chat-ui/composer-layout'
import { useMobileShell } from '@/hooks/useMobileShell'
import { useKeyboardFollow } from '@/mobile/keyboardFollow'
import { PhoneViewportContext } from '@/mobile/usePhoneViewport'
import { desktopChatDock } from '@renderer/lib/chat/native-chat-appearance.css'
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

// A translated dock would become the containing block of the fixed, full-screen editor.
function keyboardFollowTarget(dock: HTMLElement) {
  return dock.querySelector('[data-phone-expanded]') ? null : dock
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
 * A phone picker instead puts the dock in the column flow so the transcript ends above its visible bounds.
 */
export function ChatBottomDock({ reserve, inFlow, above, running = false, children }: { reserve: boolean; inFlow?: boolean; above?: ReactNode; running?: boolean; children: ReactNode }) {
  const mobile = useMobileShell()
  const ref = useRef<HTMLDivElement | null>(null)
  const [dock, setDock] = useState<HTMLDivElement | null>(null)
  const attach = useCallback((element: HTMLDivElement | null) => { ref.current = element; setDock(element); readsKeyboardInset(element) }, [])
  // In the app a falling keyboard is reported before it moves: the dock goes down with it rather than landing under it
  // (@@@keyboard-follow). A browser resizes the page only as the keyboard goes, and the dock lands there.
  useKeyboardFollow(mobile && Capacitor.isNativePlatform() ? dock : null, useContext(PhoneViewportContext), keyboardFollowTarget)
  const columnId = useId()
  const hasAbove = Boolean(above)
  useLayoutEffect(() => {
    const el = ref.current, column = el?.parentElement
    if (!el || !column) return
    // The reserved running row stays stable even when empty. Avatars avoid only
    // the cards that are actually present, using this same height observation.
    const input = el.lastElementChild as HTMLElement
    const preview = hasAbove ? el.querySelector<HTMLElement>('[data-running-bar-content]') : null
    const read = () => {
      let top = input.offsetTop
      for (const pill of el.querySelectorAll<HTMLElement>('[data-chat-dock-obstacle]')) {
        let offset = 0
        for (let node: HTMLElement | null = pill; node && node !== el; node = node.offsetParent as HTMLElement | null) offset += node.offsetTop
        top = Math.min(top, offset)
      }
      return { top, height: el.offsetHeight }
    }
    // Read before the column and its rule are written: the other way round the browser styles the page once more for it.
    const first = read()
    column.setAttribute('data-chat-dock-column', columnId)
    const { sheet, rule } = dockRule(el.ownerDocument, columnId)
    // @@@dock-rule-writes - a write to the rule re-matches it against the whole document (a stylesheet change), even with the
    // same value. The dock's width changes in every frame of a sidebar fold and its observer fires each time: write only a
    // changed height, so a fold costs no document-wide pass per frame.
    let written = ''
    const write = ({ top, height }: ReturnType<typeof read>) => {
      if (written === `${height} ${top}`) return
      written = `${height} ${top}`
      rule.style.setProperty(CHAT_DOCK_HEIGHT_VAR, `${height}px`)
      rule.style.setProperty(CHAT_DOCK_AVATAR_HEIGHT_VAR, `${height - top}px`)
    }
    const report = () => write(read())
    write(first)
    const observer = new ResizeObserver(report)
    observer.observe(el)
    if (preview) observer.observe(preview)
    return () => { observer.disconnect(); sheet.deleteRule([...sheet.cssRules].indexOf(rule)); column.removeAttribute('data-chat-dock-column') }
  }, [hasAbove, columnId])
  return (
    <>
      {reserve && !inFlow && <div aria-hidden data-chat-dock-reads="" className="h-[var(--chat-dock-h,0px)] shrink-0" />}
      <div ref={attach} data-chat-bottom-dock="" data-phone-composer-flow={inFlow || undefined} data-running-status={running || undefined} className={`${composerSlotClass} ${inFlow ? 'relative! shrink-0' : 'absolute!'} ${mobile ? 'gg-phone-chat-dock' : desktopChatDock}`}>
        <div className={`${composerSlotInnerClass} pb-0! pointer-events-none!`}>{above}</div>
        <div className={composerSlotInnerClass}>{children}</div>
      </div>
    </>
  )
}
