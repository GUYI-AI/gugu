// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { selectionMenuApi } from '../../../../apps/desktop/src/session/app-runtime/selection-menu'

/** A selection told again only moves the bar it already has; a press then acts on what is shown now, not on the first. */
describe('a press on a moved selection bar', () => {
  const button = (id: string) => document.querySelector<HTMLElement>(`.gugu-selection-menu [data-file-selection-action="${id}"]`)!

  it('calls the latest onPress when the same buttons come with a new one (API 83)', () => {
    const api = selectionMenuApi({} as never)
    const items = [{ text: '1' }, { id: 'send', label: 'Send' }]
    const first = vi.fn()
    const latest = vi.fn()
    try {
      api.showBar({ rect: { x: 30, y: 200, width: 40, height: 16 }, items, onPress: first })
      const node = button('send')
      api.showBar({ rect: { x: 60, y: 200, width: 40, height: 16 }, items, onPress: latest })
      expect(button('send')).toBe(node)
      node.click()
      expect(first).not.toHaveBeenCalled()
      expect(latest).toHaveBeenCalledWith('send')
    } finally {
      api.showBar(null)
    }
  })

  it('hands the selection where it is now to the host (API 60)', () => {
    const selectionAction = vi.fn(async () => undefined)
    const api = selectionMenuApi({ appFiles: { selectionAction } } as never)
    const file = { chat: '0b6d3a52-5a3e-4b70-9f0e-1d2c3b4a5f70', id: '0b6d3a52-5a3e-4b70-9f0e-1d2c3b4a5f71' }
    api.remember(file, [{ id: 'copy', label: 'Copy' }, { id: 'send', label: 'Comment' }])
    const words = { file, places: [{ at: { lines: '3' } }], text: 'First' }
    try {
      api.show({ ...words, rect: { x: 30, y: 200, width: 40, height: 16 } })
      const node = button('send')
      api.show({ ...words, rect: { x: 30, y: 120, width: 40, height: 16 } })
      expect(button('send')).toBe(node)
      node.click()
      expect(selectionAction).toHaveBeenCalledWith(expect.objectContaining({ action: 'send', rect: { x: 30, y: 120, width: 40, height: 16 } }))
    } finally {
      api.show(null)
    }
  })
})
