import { act, useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { useFlowList } from '@/lib/flowList'
import '@renderer/index.css'
import { until } from '../../../../../../../tests/support/awaitCondition'

// A header drawn above the list's first row (a topic's original message) once nothing older is left to load, as
// ChatMessageList does: it comes in alone (read late) or with the last page of older rows. At a scroll of 0 the browser
// does not anchor; WebKit never does, which `overflow-anchor: none` stands for here.
let root: Root, host: HTMLDivElement
let showHeader: (shown: boolean) => void = () => {}
let loadLastPage: () => void = () => {}
const older = Array.from({ length: 10 }, (_, i) => `o${i}`), newer = Array.from({ length: 10 }, (_, i) => `n${i}`)
function Scene() {
  const [rows, setRows] = useState(newer)
  const [header, setHeader] = useState(false)
  showHeader = setHeader
  loadLastPage = () => { setRows([...older, ...newer]); setHeader(true) }
  const scrollerRef = useRef<HTMLDivElement>(null), contentRef = useRef<HTMLDivElement>(null)
  const { start, end } = useFlowList({ scrollerRef, contentRef, resetKey: 'fixture', rowIds: rows, header, landing: { index: 'LAST', align: 'end' }, followTail: true, atBottomThreshold: 80 })
  return (
    <div ref={scrollerRef} data-flow-view="" style={{ height: 300, width: 400, overflowY: 'auto', overflowAnchor: 'none' }}>
      <div ref={contentRef}>
        {start === 0 && header ? <div data-header="" style={{ height: 120 }}>original message</div> : null}
        {rows.slice(start, end).map((id, offset) => <div key={id} data-row={id} aria-posinset={start + offset + 1} style={{ height: 100 }}>{id}</div>)}
      </div>
    </div>
  )
}
const view = () => host.querySelector<HTMLElement>('[data-flow-view]')!
const row = (id: string) => host.querySelector<HTMLElement>(`[data-row="${id}"]`)
const y = (element: Element) => element.getBoundingClientRect().top - view().getBoundingClientRect().top
const frames = async (count = 4) => { for (let i = 0; i < count; i++) await new Promise<void>((resolve) => requestAnimationFrame(() => resolve())) }
beforeEach(async () => {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => root.render(<Scene />))
  await until('landed at the end', () => Boolean(row('n9')))
  // The reader scrolls to the very start of what is loaded and rests there.
  await until('at the start of the loaded rows', () => { view().scrollTop = 0; return Boolean(row('n0')) && view().scrollTop === 0 })
  await frames()
})
afterEach(() => { root.unmount(); host.remove() })

it('the header alone coming in above a reader at the start is shown to them', async () => {
  await act(async () => showHeader(true))
  await frames()
  expect(view().scrollTop).toBe(0)
  expect(y(host.querySelector('[data-header]')!)).toBe(0)
})

it('the last page of older rows coming in with the header holds the row the reader at the start is reading', async () => {
  const reading = y(row('n1')!)
  await act(async () => loadLastPage())
  await frames()
  expect(host.querySelector('[data-header]'), 'the header is drawn above the first row').not.toBeNull()
  expect(Math.abs(y(row('n1')!) - reading)).toBeLessThanOrEqual(1)
})
