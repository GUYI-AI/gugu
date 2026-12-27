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
// ellipsis; CSS alone leaves the rest of the box blank (up to a character) between them. The longest start of the name
// that fits beside the ellipsis is found by halving, one layout read per step.
function snapCutName(name: HTMLElement) {
  name.style.maxWidth = ''
  const text = name.firstChild
  if (!(text instanceof Text) || name.scrollWidth <= name.clientWidth) return
  const ellipsis = textWidth('…', getComputedStyle(name).font)
  const room = name.getBoundingClientRect().width - ellipsis
  const ends: number[] = []
  for (const char of text.data) ends.push((ends.at(-1) ?? 0) + char.length)
  const range = document.createRange()
  range.setStart(text, 0)
  let low = 0, high = ends.length - 1, fit = 0
  while (low <= high) {
    const mid = (low + high) >> 1
    range.setEnd(text, ends[mid]!)
    const width = range.getBoundingClientRect().width
    if (width <= room) { fit = width; low = mid + 1 } else high = mid - 1
  }
  name.style.maxWidth = `${Math.ceil(fit + ellipsis)}px`
}

/**
 * A quoted message in one line, 28px high, "sender: text" cut off at the end when long; a long sender is cut first.
 * The one shape for a quoted message (a topic's original message, the message a phone reply quotes). With onOpen the
 * whole line is the button that goes to that message; end holds a control of the place using it (a close button),
 * outside that button. `reply` is a grey line led by a reply arrow; `bar` is an outlined line led by a short bar,
 * with the sender in bold, for the message a draft replies to (or, led by its own mark, what else the draft is
 * attached to: a whisper); `inline` is the line at the top of a bubble that
 * replies to another message: a tinted line led by the quote bar, which follows the bubble (`mine`).
 */
export function OneLineQuote({ sender, senderPrivate, text, label, onOpen, end, className, testId, variant = 'reply', mine, mark, lead }: {
  variant?: 'reply' | 'bar' | 'inline'
  /** `inline` only: the bubble is the reader's own. */
  mine?: boolean
  /** In place of the bar or the arrow: what the line is when it is not a quote (a whisper's eye). */
  mark?: ReactNode
  /** After the bar, before the sender: what the quoted message is when that is not words alone (a card's mark, a picture's thumbnail). */
  lead?: ReactNode
  sender: string | null
  /** `sender` is my alias for someone: it stays out of a selection (@@@private-name). */
  senderPrivate?: boolean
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
    // A new line width or a new font (the text scale, a web font arriving) re-snaps. The key is read after each snap:
    // the snap itself may narrow a bubble that fits its content, which must not loop.
    let seen = ''
    const keyOf = () => `${line.clientWidth}|${getComputedStyle(name).font}`
    const resnap = (force: boolean) => {
      if (!force && keyOf() === seen) return
      snapCutName(name)
      seen = keyOf()
    }
    // The initial resize is delivered after layout, before paint. Measuring each name during the React
    // commit instead forces layout of the entire message list while its rows are still being installed.
    // The name's own box changes height with its font size, so observing it catches a new text scale.
    const observer = new ResizeObserver(() => resnap(false))
    observer.observe(line)
    observer.observe(name)
    // Every browser the app runs in has a FontFaceSet that tells when fonts load; the unit tests' DOM (jsdom) does not.
    const fonts = typeof document.fonts?.addEventListener === 'function' ? document.fonts : null
    const fontsLoaded = () => resnap(true)
    fonts?.addEventListener('loadingdone', fontsLoaded)
    return () => { observer.disconnect(); fonts?.removeEventListener('loadingdone', fontsLoaded) }
  }, [sender])
  // The sender's name gives way first, at most about 40% of the line, so the quoted words always show (@@@quote-name-cap).
  const body = <>
    {mark ?? (variant !== 'reply' ? <span className="gg-one-line-quote-bar" aria-hidden /> : <PhoneChatReply aria-hidden />)}
    {lead}
    <span className="gg-one-line-quote-text">
      {sender && <span className="gg-one-line-quote-sender" data-private-name={senderPrivate ? '' : undefined}><Trans i18nKey="quoteLine.sender" ns="messaging" values={{ name: sender }}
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
