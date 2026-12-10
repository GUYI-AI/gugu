// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import { focusedChat } from '../../../../apps/desktop/src/session/renderer/app/screen-layout-actions'
import { screenLayout } from '../../../../apps/desktop/src/session/renderer/app/screen-layout'
import { auxWindows } from '../../../../apps/desktop/src/session/renderer/app/aux-windows'
import { setAuxLayer } from '../../../../apps/desktop/src/session/renderer/app/aux-layers'

const undo: Array<() => void> = []
afterEach(() => { while (undo.length) undo.pop()!() })

/** A topic in a window of its own: another document drawn by this renderer, as aux-window-host makes it. */
function topicWindow(chatId: string): Document {
  const doc = document.implementation.createHTMLDocument('pop-out')
  const id = auxWindows.add({ kind: 'chat', chatId })
  auxWindows.setHandle(id, { document: doc, closed: false } as unknown as Window)
  undo.push(() => { auxWindows.remove(id); auxWindows.closed(id) })
  undo.push(setAuxLayer(doc, doc.createElement('div'), doc.createElement('div')))
  return doc
}

it('is the pop-out\'s conversation when the request came from it, the screen\'s otherwise', () => {
  screenLayout.show({ kind: 'chat', chatId: 'group' })
  const popOut = topicWindow('topic')
  expect(focusedChat(), 'nothing pressed yet: the main screen').toBe('group')

  popOut.dispatchEvent(new Event('pointerdown'))
  expect(focusedChat(), 'pressed in the pop-out: its topic, not the group behind it').toBe('topic')

  document.dispatchEvent(new Event('pointerdown'))
  expect(focusedChat(), 'pressed in the main window again').toBe('group')
})
