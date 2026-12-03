// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { selectionMenuApi } from '../../../../apps/desktop/src/session/app-runtime/selection-menu'

/** The file menu (showContextMenu) and the selection menu (showSelection, API 60) are two things: never both on screen. */
describe('the selection menu while the file menu is open', () => {
  const file = { chat: '0b6d3a52-5a3e-4b70-9f0e-1d2c3b4a5f70', id: '0b6d3a52-5a3e-4b70-9f0e-1d2c3b4a5f71' }
  const rect = { x: 10, y: 10, width: 40, height: 16 }
  const drawn = () => document.querySelector('.gugu-selection-menu')
  const opened = () => {
    const api = selectionMenuApi({ appFiles: { selectionAction: async () => undefined }, clipboard: { writeText: async () => undefined } } as never)
    api.remember(file, [{ id: 'copy', label: 'Copy' }, { id: 'cite', label: 'Quote' }])
    return api
  }

  it('goes while it is open, is not drawn for a selection told meanwhile, and comes back when the page tells one after', () => {
    const api = opened()
    const words = { file, places: [{ at: { lines: '3' } }], text: 'First', rect }
    api.show(words)
    expect(drawn()).not.toBeNull()
    const release = api.hold()
    expect(drawn()).toBeNull()
    api.show({ ...words, text: 'word' })
    expect(drawn()).toBeNull()
    release()
    expect(drawn()).toBeNull()
    api.show(words)
    expect(drawn()).not.toBeNull()
    api.show(null)
  })
})
