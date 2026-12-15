import { registerKeyLayer } from '@renderer/lib/commands/keyboard-dispatcher'
import { selectionKey } from '@shared/extensions/selection-menu-dom'

// The document still owns the selection when Alt+F10 enters the toolbar. Once inside, a sheet
// may stop navigation before document bubble, so handle those keys on the toolbar itself.
export function bindSelectionToolbar(menu: HTMLElement) {
  menu.dataset.keyCapture = ''
  const enter = registerKeyLayer((event, owner) => {
    if (!owner && event.key === 'F10') selectionKey(menu, event)
  }, menu.ownerDocument)
  const navigate = (event: KeyboardEvent) => {
    if (event.defaultPrevented || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    selectionKey(menu, event)
  }
  menu.addEventListener('keydown', navigate)
  return () => {
    enter()
    delete menu.dataset.keyCapture
    menu.removeEventListener('keydown', navigate)
  }
}
