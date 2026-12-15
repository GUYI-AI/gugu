// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { placeSelectionMenu } from '../../../../apps/desktop/src/session/shared/extensions/selection-menu-dom'

/**
 * The one selection bar's place, the same in every scene: over the selection (it covers neither the words nor what is
 * picked next below them — a slide's next shape), under it only when there is no room above; docked at the bottom middle
 * for `rect: null`; hidden while the selection is out of view.
 */
describe('where the one selection bar goes', () => {
  const viewport = { width: 800, height: 600 }
  const bar = () => {
    const menu = document.createElement('div')
    Object.defineProperty(menu, 'offsetWidth', { value: 200 })
    Object.defineProperty(menu, 'offsetHeight', { value: 40 })
    return menu
  }
  const at = (menu: HTMLElement) => [parseFloat(menu.style.left), parseFloat(menu.style.top)]

  it('over the selection, 8 px above it', () => {
    const menu = bar()
    placeSelectionMenu(menu, { x: 100, y: 300, width: 120, height: 40 }, viewport)
    expect(menu.hidden).toBe(false)
    expect(at(menu)).toEqual([100, 300 - 8 - 40])
  })

  it('under it when there is no room above', () => {
    const menu = bar()
    placeSelectionMenu(menu, { x: 100, y: 20, width: 120, height: 30 }, viewport)
    expect(at(menu)).toEqual([100, 20 + 30 + 8])
  })

  it('kept inside the viewport sideways', () => {
    const menu = bar()
    placeSelectionMenu(menu, { x: 700, y: 300, width: 80, height: 20 }, viewport)
    expect(at(menu)).toEqual([800 - 200 - 8, 300 - 8 - 40])
  })

  it('docked at the bottom middle for no box; hidden while the box is out of view', () => {
    const docked = bar()
    placeSelectionMenu(docked, null, viewport)
    expect(at(docked)).toEqual([(800 - 200) / 2, 600 - 40 - 16])
    const away = bar()
    placeSelectionMenu(away, { x: 100, y: -200, width: 120, height: 40 }, viewport)
    expect(away.hidden).toBe(true)
  })
})
