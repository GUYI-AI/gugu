import { registerKeyLayer } from '@renderer/lib/commands/key-layers'
import { selectionKey } from '@shared/extensions/selection-menu-dom'

// Alt+F10 starts in the document. Inside the toolbar, handle navigation before the enclosing sheet stops bubbling.
export function bindSelectionToolbar(menu: HTMLElement) {
  menu.dataset.keyCapture = ''
  const stop = registerKeyLayer((event, owner) => {
    if (!owner) selectionKey(menu, event)
  }, menu.ownerDocument)
  return () => {
    stop()
    delete menu.dataset.keyCapture
  }
}
