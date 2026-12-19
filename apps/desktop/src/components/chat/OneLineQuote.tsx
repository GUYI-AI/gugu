import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { Trans } from 'react-i18next'
import { PhoneChatReply } from '@/lib/icons'
import './one-line-quote.css'

let measureCanvas: HTMLCanvasElement | undefined
function textWidth(text: string, font: string): number {
  const context = (measureCanvas ??= document.createElement('canvas')).getContext('2d')
  if (!context) throw new Error('OneLineQuote: no 2d canvas to measure the ellipsis')
  context.font = font
  return context.measureText(text).width
}

// @@@quote-name-snap - a cut name's box ends at its last whole character plus the ellipsis, so the colon follows the
// ellipsis; CSS alone leaves the rest of the box blank (up to a character) between them.
function snapCutName(name: HTMLElement) {
  name.style.maxWidth = ''
  const text = name.firstChild
  if (!(text instanceof Text) || name.scrollWidth <= name.clientWidth) return
  const room = name.getBoundingClientRect().width
  const ellipsis = textWidth('…', getComputedStyle(name).font)
  const range = document.createRange()
  range.setStart(text, 0)
  let fit = 0, end = 0
  for (const char of text.data) {
    end += char.length
    range.setEnd(text, end)
    const width = range.getBoundingClientRect().width
    if (width + ellipsis > room) break
    fit = width
  }
  name.style.maxWidth = `${Math.ceil(fit + ellipsis)}px`
}

/**
 * A quoted message in one line, 28px high, "sender: text" cut off at the end when long; a long sender is cut first.
 * The one shape for a quoted message (a topic's original message, the message a phone reply quotes). With onOpen the
 * whole line is the button that goes to that message; end holds a control of the place using it (a close button),
 * outside that button. `reply` is a grey line led by a reply arrow; `bar` is an outlined line led by a short bar,
 * with the sender in bold, for the message a draft replies to; `inline` is the line at the top of a bubble that
 * replies to another message: a tinted line led by the quote bar, which follows the bubble (`mine`).
 */
export function OneLineQuote({ sender, text, label, onOpen, end, className, testId, variant = 'reply', mine }: {
  variant?: 'reply' | 'bar' | 'inline'
  /** `inline` only: the bubble is the reader's own. */
  mine?: boolean
  sender: string | null
  text: string
  /** What pressing the line does (its tooltip); its accessible name stays the line it shows. */
  label?: string
  onOpen?: () => void
  end?: ReactNode
  className?: string
  testId?: string
}) {
  const nameRef = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const name = nameRef.current, line = name?.closest<HTMLElement>('.gg-one-line-quote')
    if (!name || !line) return
    snapCutName(name)
    // Only a new line width re-snaps: the snap itself may narrow a bubble that fits its content, which must not loop.
    let width = line.clientWidth
    const observer = new ResizeObserver(() => {
      if (line.clientWidth === width) return
      snapCutName(name)
      width = line.clientWidth
    })
    observer.observe(line)
    return () => observer.disconnect()
  }, [sender])
  // The sender's name gives way first, at most about 40% of the line, so the quoted words always show (@@@quote-name-cap).
  const body = <>
    {variant !== 'reply' ? <span className="gg-one-line-quote-bar" aria-hidden /> : <PhoneChatReply aria-hidden />}
    <span className="gg-one-line-quote-text">
      {sender && <span className="gg-one-line-quote-sender"><Trans i18nKey="quoteLine.sender" ns="messaging" values={{ name: sender }}
        components={{ name: <span ref={nameRef} className="gg-one-line-quote-name" /> }} /></span>}
      <span className="gg-one-line-quote-words">{text}</span>
    </span>
  </>
  return <div className={className ? `gg-one-line-quote ${className}` : 'gg-one-line-quote'} data-variant={variant} data-mine={mine || undefined} data-testid={testId}>
    {onOpen
      ? <ButtonPrimitive type="button" className="gg-one-line-quote-open" title={label} onClick={onOpen}>{body}</ButtonPrimitive>
      : <div className="gg-one-line-quote-open">{body}</div>}
    {end}
  </div>
}
