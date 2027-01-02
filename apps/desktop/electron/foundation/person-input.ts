import type { WebContents } from 'electron'

/**
 * @@@person-input - Whether the person at this computer has just pressed in a page. What an agent or a viewer on another
 * computer puts in looks the same to the page; Electron reports it while the call that puts it in runs, so that call is
 * marked (`injectInput`) and nothing reported meanwhile counts. Their press is forgotten once the keyboard leaves the page.
 */
let injecting = 0
const pressed = new WeakMap<WebContents, number>()
/** How long a press lasts, as a browser's own user activation does. */
const JUST_MS = 5_000

export function injectInput<T>(send: () => T): T {
  injecting += 1
  try {
    return send()
  } finally {
    injecting -= 1
  }
}

export const injectingInput = () => injecting > 0

export function watchPersonInput(contents: WebContents): void {
  const note = () => { if (!injectingInput()) pressed.set(contents, Date.now()) }
  contents.on('before-mouse-event', (_event, mouse) => { if (mouse.type === 'mouseDown') note() })
  contents.on('before-input-event', (_event, input) => { if (input.type === 'keyDown') note() })
  contents.on('blur', () => { pressed.delete(contents) })
}

export function personJustPressed(contents: WebContents): boolean {
  const at = pressed.get(contents)
  return at !== undefined && Date.now() - at <= JUST_MS
}
