import { act, useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { cdp } from 'vitest/browser'
import { useFlowList } from '@/lib/flowList'
import '@renderer/index.css'
import { until } from '../../../../../../../tests/support/awaitCondition'

// The end of the list moves in whole pixels when a composer eases to its height, and by fractions when a reply streams
// on a scaled display. Both are followed; a reader's own step up, however small, is not undone.
let root: Root, host: HTMLDivElement
let setLast: (height: number) => void = () => {}
let setDock: (height: number) => void = () => {}
const rows = Array.from({ length: 12 }, (_, i) => `r${i}`)
function Scene() {
  const [last, changeLast] = useState(100), [dock, changeDock] = useState(40)
  setLast = changeLast; setDock = changeDock
  const scrollerRef = useRef<HTMLDivElement>(null), contentRef = useRef<HTMLDivElement>(null)
  const { start, end } = useFlowList({ scrollerRef, contentRef, resetKey: 'fixture', rowIds: rows, landing: { index: 'LAST', align: 'end' }, followTail: true, atBottomThreshold: 80 })
  return (
    <div ref={scrollerRef} data-flow-view="" style={{ height: 300, width: 400, overflowY: 'auto', overflowAnchor: 'auto' }}>
      <div ref={contentRef}>{rows.slice(start, end).map((id, offset) => (
        <div key={id} data-row={id} aria-posinset={start + offset + 1} style={{ height: id === 'r11' ? last : 100 }}>{id}</div>
      ))}<div aria-hidden style={{ height: dock }} /></div>
    </div>
  )
}
const view = () => host.querySelector<HTMLElement>('[data-flow-view]')!
const gap = () => view().scrollHeight - view().clientHeight - view().scrollTop
const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
const frames = async (count: number) => { for (let i = 0; i < count; i++) await frame() }
const scale = (deviceScaleFactor: number) => cdp().send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 1024, deviceScaleFactor, mobile: false })
beforeEach(async () => {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => root.render(<Scene />))
  await until('landed at the end', () => gap() < 1)
  await frames(4)
})
afterEach(async () => { root.unmount(); host.remove(); await cdp().send('Emulation.clearDeviceMetricsOverride') })

it('room that grows one pixel a frame below the last message is followed to its end', async () => {
  for (let height = 41; height <= 60; height++) { await act(async () => setDock(height)); await frame() }
  await frames(4)
  expect(gap()).toBe(0)
})

it('a reader who steps up one pixel stays there, also while the last message grows', async () => {
  view().scrollTop -= 1
  await frames(6)
  expect(gap(), 'the step is not undone').toBe(1)
  for (let step = 1; step <= 5; step++) {
    const before = view().scrollTop
    view().scrollTop -= 1
    await act(async () => setLast(100 + step))
    await frames(3)
    expect(view().scrollTop, 'growth in the same frame does not undo it either').toBe(before - 1)
  }
})

it.each([1, 1.25, 1.5])('at %d× a streaming reply is followed without jumping back or writing every frame', async (factor) => {
  await scale(factor)
  await until('scaled', () => window.devicePixelRatio === factor)
  await frames(4)
  const scroller = view(), native = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!
  let writes = 0
  Object.defineProperty(scroller, 'scrollTop', { configurable: true, get: () => native.get!.call(scroller), set: (top: number) => { writes++; native.set!.call(scroller, top) } })
  const tops: number[] = [scroller.scrollTop], gaps: number[] = []
  for (let step = 1; step <= 60; step++) {
    // Text lines, a late half line, and frames in which nothing grows.
    if (step % 3) await act(async () => setLast(100 + step * 3.37))
    await frames(2)
    tops.push(scroller.scrollTop); gaps.push(gap())
  }
  expect(Math.min(...tops.slice(1).map((top, i) => top - tops[i]!)), 'never goes back up').toBeGreaterThanOrEqual(0)
  expect(Math.max(...gaps), 'ends each step at the end').toBeLessThan(1)
  expect(writes, 'one write for a growth at most').toBeLessThanOrEqual(40 * 2)
  writes = 0
  let scrolls = 0
  scroller.addEventListener('scroll', () => { scrolls++ })
  await frames(20)
  expect([writes, scrolls], 'still once the reply ends').toEqual([0, 0])
})
