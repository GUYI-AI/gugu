/** Who asked the app to quit, read from the stack inside a `before-quit` listener. `app.quit()` emits that event on its
 * caller's own stack; macOS's native Quit (⌘Q, the app menu, `role: 'quit'`), a signal, the debugging port and the end
 * of the desktop session reach the listener with no code of ours underneath (on Linux Chromium turns a signal into an
 * ordinary quit). */
export function quitCaller(stack: string | undefined): string {
  // Line 0 is the message and line 1 the listener itself; `node:` frames are the emit and the timers or IPC under it.
  const frames = (stack ?? '').split('\n').slice(2).map(line => line.trim().replace(/^at /, ''))
    .filter(frame => frame && !/(^|\()node:/.test(frame))
    // Where a file is installed names the account on this computer; the file name is enough.
    .map(frame => frame.replace(/(^|\()(?:file:)?[^()]*[\\/]/, '$1'))
  return frames.join(' < ') || 'no code of the app asked: ⌘Q / the app menu\'s Quit, a signal, the debugging port or the session ending'
}
