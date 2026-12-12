// An App page script (preinstalled-apps/*) owns its page: it listens on window and document for as long as the page
// lives. Imported into a test file's window, it leaves when the file ends (call what this returns in afterAll) — its
// listeners with it, or the next file in the worker gets the keydowns and scrolls it answers.
export async function importPageScript(load: () => Promise<unknown>): Promise<() => void> {
  const added: [EventTarget, string, EventListenerOrEventListenerObject | null, boolean | EventListenerOptions | undefined][] = []
  const targets: EventTarget[] = [window, document]
  const own = targets.map(target => Object.getOwnPropertyDescriptor(target, 'addEventListener'))
  for (const target of targets) {
    const add = target.addEventListener
    const recording: EventTarget['addEventListener'] = function (this: EventTarget, type, listener, options) {
      added.push([target, type, listener, options])
      return add.call(this, type, listener, options)
    }
    // Defined, not assigned: on the jsdom global an assignment would stay in the accessor after the one below is put back.
    Object.defineProperty(target, 'addEventListener', { value: recording, configurable: true, writable: true })
  }
  try {
    await load()
  } finally {
    // In a jsdom worker `window` is the global, whose addEventListener is an accessor of vitest's environment.
    targets.forEach((target, i) => own[i] ? Object.defineProperty(target, 'addEventListener', own[i]) : delete (target as Partial<EventTarget>).addEventListener)
  }
  return () => {
    for (const [target, type, listener, options] of added) target.removeEventListener(type, listener, options)
  }
}
