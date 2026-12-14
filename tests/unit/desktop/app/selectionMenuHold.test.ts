// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { createGugu } from '../../../../apps/desktop/src/session/app-runtime/create-gugu'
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

  it('routes selection keys through the guest page even outside a modal, after the focused control', async () => {
    const { files } = createGugu({
      appFiles: { open: async () => ({ entry: file, selectionMenu: [{ id: 'copy', label: 'Copy' }, { id: 'cite', label: 'Quote' }] }),
        selectionAction: async () => {} },
      modal: {}, onModalFocus: () => () => {},
    } as never, { files: async () => ({ openFile: async () => file }) as never }) as { files: {
      open(file: unknown): Promise<unknown>; showSelection(value: unknown): void
    } }
    const key = (key: string) => new KeyboardEvent('keydown', { key, altKey: key === 'F10', bubbles: true, cancelable: true })
    await files.open(file)
    try {
      files.showSelection({ file, places: [{ at: { lines: '3' } }], text: 'First', rect })
      const taken = key('F10')
      taken.preventDefault()
      document.body.dispatchEvent(taken)
      expect(document.activeElement).toBe(document.body)
      document.body.dispatchEvent(key('F10'))
      expect(document.activeElement).toBe(drawn()!.firstElementChild)
      document.activeElement!.dispatchEvent(key('ArrowRight'))
      expect(document.activeElement).toBe(drawn()!.lastElementChild)
    } finally {
      files.showSelection(null)
    }
  })

  it('uses the phone Files header for the same menu and drops it on collapse', () => {
    const bar = document.body.appendChild(document.createElement('div'))
    bar.dataset.fileSelectionHeader = ''
    const api = opened()
    try {
      api.show({ file, places: [{ at: { lines: '3' } }], text: 'First', rect })
      expect(bar.querySelector('[data-file-selection-action="copy"]')).not.toBeNull()
      expect(bar.querySelector('[data-file-selection-action="cite"]')).not.toBeNull()
      api.show(null)
      expect(bar.childElementCount).toBe(0)
    } finally {
      api.show(null)
      bar.remove()
    }
  })

  it('does not send stale or partial locations from Files, even for an unchanged desktop range', () => {
    const api = opened()
    const valid = { file, places: [{ at: { lines: '3' } }], text: 'First', rect }
    const ids = () => [...document.querySelectorAll<HTMLElement>('[data-file-selection-action]')].map(item => item.dataset.fileSelectionAction)
    try {
      api.show(valid)
      expect(ids()).toEqual(['copy', 'cite'])
      api.show({ ...valid, places: [] })
      expect(ids()).toEqual(['copy'])
      api.show({ ...valid, places: Array(9).fill(valid.places[0]) })
      expect(ids()).toEqual(['copy'])
      api.show({ ...valid, text: 'a'.repeat(16385) })
      expect(ids()).toEqual(['copy'])
      api.show(valid)
      expect(ids()).toEqual(['copy', 'cite'])
    } finally {
      api.show(null)
    }
  })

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
