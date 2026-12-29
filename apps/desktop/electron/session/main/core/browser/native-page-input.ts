import type { WebContents } from 'electron';

/**
 * @@@native-page-input - Keys and text given to a page through its own WebContents, in the page protocol's words: they
 * reach that page and no other, in front or not. The page protocol's own `Input` does not promise that for a <webview>
 * (an App's page), where it goes with the window's keyboard.
 */
export async function nativePageKeyboard(page: WebContents, method: string, params: Record<string, unknown>, options: { skipIfUnhandled?: boolean } = {}): Promise<void> {
  if (method === 'Input.insertText') { await page.insertText(String(params.text ?? '')); return; }
  sendKey(page, params, options);
  if (params.type !== 'keyUp') await keyTaken(page);
}

/** The pages a driver's key is being given to, for as long as Electron tells of it (`before-input-event`, which is synchronous). */
export const drivenPages = new WeakSet<WebContents>();

function sendKey(page: WebContents, params: Record<string, unknown>, { skipIfUnhandled }: { skipIfUnhandled?: boolean }): void {
  // Electron names the arrows without the DOM's prefix, and takes `ArrowUp` for no key at all.
  const keyCode = String(params.key).replace(/^Arrow/, '');
  const modifiers = [...(Number(params.modifiers) & 1 ? ['alt' as const] : []), ...(Number(params.modifiers) & 2 ? ['control' as const] : []),
    ...(Number(params.modifiers) & 4 ? ['meta' as const] : []), ...(Number(params.modifiers) & 8 ? ['shift' as const] : [])];
  // Electron reads `skipIfUnhandled` without declaring it: a key the page leaves alone then goes no further (no menu shortcut).
  const send = (event: { type: 'keyDown' | 'keyUp' | 'char'; keyCode: string; modifiers?: typeof modifiers }) =>
    page.sendInputEvent({ ...event, ...(skipIfUnhandled ? { skipIfUnhandled } : {}) } as Electron.KeyboardInputEvent);
  if (skipIfUnhandled) drivenPages.add(page);
  try {
    send({ type: params.type === 'keyUp' ? 'keyUp' : 'keyDown', keyCode, modifiers });
    if (params.type !== 'keyUp' && typeof params.text === 'string') send({ type: 'char', keyCode: params.text });
  } finally { drivenPages.delete(page); }
}

// @@@key-before-text - sendInputEvent returns before the page has the key, and insertText reaches the page another way, so
// text typed right after Enter or Backspace could land before it. A round trip through the page's main thread puts the key
// ahead. The frame's, not the contents': that one waits out a page load. Bounded for a page that does not answer.
async function keyTaken(page: WebContents): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([page.mainFrame.executeJavaScript('0'), new Promise<void>(resolve => { timer = setTimeout(resolve, 500); })])
    .catch(() => {});
  clearTimeout(timer);
}
