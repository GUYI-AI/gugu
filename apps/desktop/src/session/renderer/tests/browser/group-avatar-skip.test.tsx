import { act, Profiler, StrictMode, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { GroupAvatarSlot } from '@/components/chat/StickyGroupAvatar'
import { MessageRow } from '@/components/chat/MessageRow'
import '@renderer/index.css'
import '@/styles/tokens.css'
import { until } from '../../../../../../../tests/support/awaitCondition'

let root: Root, host: HTMLDivElement
let setWidth: (width: number) => void = () => {}
const TEXT = 'A bubble long enough to wrap onto more lines when its column gets narrower than it was. '.repeat(3)

// The shape MessageList + MessageBubble give a row: the real MessageRow (avatar track + body), and in its body the avatar slot
// beside the message column, which holds the bubble. A laid-out row's body is content-visibility:auto (tokens.css); the avatar
// track is outside it (@@@avatar-track). groupSize rows per group; the last row of each group is its tail, with the track.
// codeBlockRow: that row's bubble also holds a block the browser may skip on its own (content-visibility:auto inline),
// below a tall paragraph, so the bubble is in view while the code block is not.
// mine: the avatar slot after the column, as an own message draws it. scale: the list inside an ancestor's transform (a
// popup scaling in as it opens).
function Scene({ rows, groupSize = 2, codeBlockRow, mine, scale }: { rows: number; groupSize?: number; codeBlockRow?: number; mine?: boolean; scale?: number }) {
  const [width, setState] = useState(500)
  setWidth = setState
  // The scroller is positioned, as MessageList's is: the avatar tracks are absolute and scroll with their rows.
  const avatar = (index: number) => <GroupAvatarSlot wide={false} groupedWithPrev={index % groupSize !== 0} groupedWithNext={index % groupSize !== groupSize - 1}><button>Avatar</button></GroupAvatarSlot>
  return <div style={scale ? { transform: `scale(${scale})`, transformOrigin: '0 0' } : undefined}><div data-scroller="" style={{ height: 300, width, overflowY: 'auto', position: 'relative' }}>
    <div>{Array.from({ length: rows }, (_, index) =>
      <MessageRow key={index} messageId={String(index)}>
        <div style={{ display: 'flex' }}>
          {!mine && avatar(index)}
          <div data-message-bubble-column="" style={{ flex: 1, minWidth: 0 }}><div data-message-bubble-row="">{TEXT}{index === codeBlockRow && <>
            <div style={{ height: 4000 }} />
            <div className="gg-md-code" style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 200px' }}><pre data-code="">{'const x = 1\n'.repeat(8)}</pre></div>
          </>}</div></div>
          {mine && avatar(index)}
        </div>
      </MessageRow>)}</div>
  </div></div>
}

const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
const frames = async (count: number) => { for (let i = 0; i < count; i++) await frame() }
const row = (index: number) => host.querySelector<HTMLElement>(`[data-msg-id="${index}"]`)!
const bubble = (index: number) => row(index).querySelector('[data-message-bubble-row]')!.getBoundingClientRect()
const layer = (index: number) => row(index).querySelector<HTMLElement>('[data-avatar-track]')!
// What the track has to be: from the group's first bubble top to the tail's bubble bottom.
const expected = (tail: number) => bubble(tail).bottom - bubble(tail - 1).top

let bubbleReads = 0
const nativeRect = Element.prototype.getBoundingClientRect
beforeEach(() => {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  bubbleReads = 0
  Element.prototype.getBoundingClientRect = function (this: Element) {
    if (this.hasAttribute('data-message-bubble-row')) bubbleReads++
    return nativeRect.call(this)
  }
})
afterEach(() => { Element.prototype.getBoundingClientRect = nativeRect; root.unmount(); host.remove() })

async function readsPerWidthChange(rows: number) {
  await act(async () => root.render(<Scene rows={rows} />))
  // Offscreen row bodies are skipped (their contents report hidden) before the width changes.
  await until('offscreen rows skipped', () => !row(rows - 1).querySelector('[data-message-bubble-row]')!.checkVisibility({ contentVisibilityAuto: true }))
  await frames(3)
  bubbleReads = 0
  await act(async () => setWidth(320))
  await frames(3)
  return bubbleReads
}

it('reads only the shown group tails when the list width changes, however many rows are mounted', async () => {
  const few = await readsPerWidthChange(20)
  act(() => root.unmount()); root = createRoot(host)
  const many = await readsPerWidthChange(200)
  expect(few).toBeGreaterThan(0)
  expect(many).toBe(few)
})

it('measures a tail that was skipped during the width change when it is scrolled into view', async () => {
  await readsPerWidthChange(200)
  // Shown tails were measured at the new width.
  expect(Number.parseFloat(layer(1).style.height)).toBeCloseTo(expected(1), 0)
  const tail = 151
  row(tail).scrollIntoView({ block: 'center' })
  await until('skipped tail measured on unskip', () => Math.abs(Number.parseFloat(layer(tail).style.height) - expected(tail)) < 1)
})

it('paints a group avatar at the bottom of the view while its tail is below it, and hit-tests it there', async () => {
  await act(async () => root.render(<Scene rows={40} groupSize={10} />))
  // Group 1 is rows 10–19. Put row 12 at the top of the view: its tail (row 19) is far below the view.
  const scroller = host.querySelector<HTMLElement>('[data-scroller]')!
  scroller.scrollTop += row(12).getBoundingClientRect().top - scroller.getBoundingClientRect().top
  await until('offscreen rows skipped', () => !row(39).querySelector('[data-message-bubble-row]')!.checkVisibility({ contentVisibilityAuto: true }))
  await frames(3)
  const view = scroller.getBoundingClientRect()
  expect(row(19).getBoundingClientRect().top).toBeGreaterThan(view.bottom)
  const avatar = row(19).querySelector('button')!.getBoundingClientRect()
  // Sticky at the bottom of the view, inside it.
  expect(avatar.bottom).toBeLessThanOrEqual(view.bottom)
  expect(avatar.bottom).toBeGreaterThan(view.bottom - 40)
  // Painted there: the hit test lands on this group's avatar, not on what is under it.
  expect(document.elementFromPoint(avatar.left + avatar.width / 2, avatar.top + avatar.height / 2)).toBe(row(19).querySelector('button'))
})

it('hit-tests a group avatar beside its own bubble, over its row\'s skippable body', async () => {
  await act(async () => root.render(<Scene rows={4} groupSize={2} />))
  await until('rows laid out', () => row(3).hasAttribute('data-laid-out'))
  await frames(3)
  const avatar = row(1).querySelector('button')!.getBoundingClientRect()
  expect(document.elementFromPoint(avatar.left + avatar.width / 2, avatar.top + avatar.height / 2)).toBe(row(1).querySelector('button'))
})

it('keeps measuring a shown row when content inside its bubble is skipped', async () => {
  // One row per group, so a row taken for skipped parks its own group's measure.
  await act(async () => root.render(<Scene rows={3} groupSize={1} codeBlockRow={0} />))
  // Row 0's column is in view; the code block 4000 px down its bubble is not, and is skipped.
  await until('code block skipped', () => !row(0).querySelector('[data-code]')!.checkVisibility({ contentVisibilityAuto: true }))
  await frames(3)
  await act(async () => setWidth(320))
  await frames(3)
  // The paragraph wraps onto more lines, so the bubble grew; the layer follows it.
  expect(Number.parseFloat(layer(0).style.height)).toBeCloseTo(bubble(0).height, 0)
})

it('places an own message\'s avatar on its gutter while an ancestor is scaled', async () => {
  // Rects are read through the transform, the margins written are layout px: the track lands on the gutter, not short of it.
  await act(async () => root.render(<Scene rows={2} groupSize={2} mine scale={0.5} />))
  await until('track placed', () => layer(1).style.marginLeft !== '')
  await frames(3)
  const gutter = row(1).querySelector<HTMLElement>('[data-message-bubble-column]')!.nextElementSibling as HTMLElement
  expect(Number.parseFloat(layer(1).style.marginLeft)).toBeCloseTo(gutter.offsetLeft, 0)
  expect(Number.parseFloat(layer(1).style.width)).toBeCloseTo(gutter.offsetWidth, 0)
  // And it spans the group's bubbles in layout px: their on-screen span, unscaled.
  expect(Number.parseFloat(layer(1).style.height) * 0.5).toBeCloseTo(expected(1), 0)
})

it('mounts the avatar in the first follow-up commit and releases its track when the group grows', async () => {
  const commits: boolean[] = []
  const onRender = () => { commits.push(!!host.querySelector('[data-avatar-track] button')) }
  let clicks = 0
  const render = (groupedWithNext: boolean) => act(async () => root.render(
    <StrictMode><Profiler id="row" onRender={onRender}>
      <div style={{ position: 'relative' }}>
        <MessageRow messageId="0">
          <div onClick={() => clicks++}>
            <GroupAvatarSlot wide={false} groupedWithPrev={false} groupedWithNext={groupedWithNext}>
              <button>Avatar</button>
            </GroupAvatarSlot>
            <div data-message-bubble-row="">Message</div>
          </div>
        </MessageRow>
      </div>
    </Profiler></StrictMode>
  ))
  await render(false)
  expect(commits.indexOf(true)).toBe(1)
  const track = layer(0), body = row(0).querySelector('[data-row-body]')
  expect(track.nextElementSibling).toBe(body)
  const button = track.querySelector('button')!
  button.focus()
  expect(document.activeElement).toBe(button)
  button.click()
  expect(clicks).toBe(1)

  await render(true)
  expect(track.isConnected).toBe(false)
  expect(layer(0)).toBeNull()
  await render(false)
  expect(row(0).querySelectorAll('[data-avatar-track]')).toHaveLength(1)
  expect(layer(0).querySelector('button')).not.toBeNull()
  expect(layer(0).nextElementSibling).toBe(body)
})
