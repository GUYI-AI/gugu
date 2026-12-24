import { describe, expect, it } from 'vitest'
import { phoneMenuLayout } from '../../../../apps/desktop/src/components/chat/phoneMessageMenuLayout'

const screen = { top: 0, left: 0, width: 390, height: 844 }
const layout = (height: number) => phoneMenuLayout({
  bubble: { top: 400, left: 50, width: 240, height }, touchY: 410, viewport: screen,
  reactions: { width: 300, height: 48 }, list: { width: 374, height: 130 }, mine: false,
})

describe('the lifted bubble of the phone long-press menu', () => {
  // One line with no name over it is about 31px: a taller box drew an empty card under it.
  it('is as tall as the message itself when that is one short line', () => {
    expect(layout(31).preview.height).toBe(31)
    expect(layout(31).clipTop).toBe(0)
  })
  it('keeps a long message to what the screen leaves', () => {
    expect(layout(2000).preview.height).toBeLessThan(screen.height)
    expect(layout(2000).preview.height).toBeGreaterThanOrEqual(48)
  })
})
