import { contextBridge, ipcRenderer } from 'electron';
import { installProcessMetricsResponder } from './process-metrics-responder';

import {
  BACKGROUND_PAGE_ARG,
  EXTENSION_API_VERSION,
  EXTENSION_BRIDGE_CHANNEL,
  EXTENSION_BRIDGE_EVENT_CHANNEL,
  EXTENSION_THEME_CHANNEL,
  CHECK_PAGE_ARG,
  type PageCounts,
  type ExtensionBridgeRequest,
  type ExtensionBridgeResponse,
  type ExtensionHostEvent,
} from '../src/session/shared/extensions/bridge-protocol';
import { SYNC_PORT_CHANNEL, SYNC_PORT_REQUEST, SYNC_PORT_WINDOW_MESSAGE } from '../src/session/shared/extensions/app-runtime-protocol';
import { hostEventHub, hostMembers } from '../src/session/shared/extensions/host-calls';
import { escapeIsFree } from '../src/session/shared/escape-is-free';

installProcessMetricsResponder(ipcRenderer, process, 'app');

/**
 * The bridge an extension surface gets, and the only thing it gets.
 *
 * Exposed as `__guguHost`, not as `gugu`: the page's `window.gugu` is built by the platform
 * runtime (`/_gugu/<ver>/gugu.js`, which the host puts first in every App document). An
 * open file is a live Y.Doc bound to a live editor, and both must live in the App's own JS
 * world — anything crossing contextBridge is a copy. The runtime copies every member below
 * onto `window.gugu` verbatim, and builds `files` / `bind` / `codemirror` on top of
 * `appFiles` and the sync port.
 *
 * This file is the reason `hardenExtensionWebviewPreferences` deletes whatever
 * preload the renderer asked for: a preload runs with more authority than the
 * page, so **which** script that is has to be the main process's decision. The
 * renderer names a partition; main names this file.
 *
 * Everything here is a request, never an authority: each call crosses to main,
 * which resolves who is asking from the *session* the call arrived on — never
 * from anything in the payload — and checks it against what the user granted.
 * A compromised surface can lie about its arguments; it cannot lie about which
 * session it is running in. Refs #2374.
 */

async function call(method: string, args?: unknown): Promise<unknown> {
  // Whether the person's input landed in this page (a click, a key): read here, in the preload's world, where a page
  // script can neither fake nor extend it — and before anything is awaited: the activation lapses. Main judges it with
  // every other refusal (`callRefusal`), as the phone's host judges what its gate read.
  const gesture = (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation?.isActive === true;
  const response = (await ipcRenderer.invoke(EXTENSION_BRIDGE_CHANNEL, {
    method,
    args,
    gesture,
  } satisfies ExtensionBridgeRequest)) as ExtensionBridgeResponse;
  if (response.ok) {
    if (messageView && ['setTabTitle', 'setTabBadge'].includes(method)) ipcRenderer.sendToHost('gugu-widget-changed');
    // 64 The widget's content is drawn: its host shows the page in place of the last picture (extension-view-layer.tsx).
    if (messageView && method === 'ready') ipcRenderer.sendToHost('gugu-page-ready');
    return response.value;
  }
  // Carrying the code out means an extension can tell "the user said no" apart
  // from "that failed" and stop asking, instead of retrying against a wall.
  //
  // Rejected with a plain object, not an Error: contextBridge copies an Error as its message
  // only, so `code` never reached a page (measured 09-29 on the v1 verbs too). A plain object
  // crosses intact, and the runtime that builds `window.gugu` (`gugu-entry.ts`) turns it back
  // into an Error carrying `code`.
  throw { code: response.code, message: response.message, ...(response.detail ? { detail: response.detail } : {}) };
}

/*
 * Every event main sends this page, handed to its subscribers; a link, command or banner click that opened this page is held
 * for the first one (the preload runs before the page).
 */
const events = hostEventHub();
let messageView = false;
if (PerformanceObserver.supportedEntryTypes.includes('paint')) {
  const firstPaint = new PerformanceObserver(list => {
    if (list.getEntries().some(entry => entry.name === 'first-contentful-paint')) {
      ipcRenderer.sendToHost('gugu-page-painted');
      firstPaint.disconnect();
    }
  });
  firstPaint.observe({ type: 'paint', buffered: true });
}
const widgetInput = (event: Event) => {
  if (messageView && event.isTrusted) ipcRenderer.sendToHost('gugu-widget-changed');
};
window.addEventListener('input', widgetInput, true);
window.addEventListener('pointerup', widgetInput, true);
// Esc pressed in this page never reaches the host window. What the page or a field here used is not for the host.
window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing && escapeIsFree(event.target)) ipcRenderer.sendToHost('gugu-guest-escape');
});
// @@@app-page-zoom - a tab's page is zoomed by the host (bindAppPageZoom), but a pinch (a wheel with ctrlKey: a trackpad
// pinch, or Ctrl + the wheel) and ⌘/Ctrl+= are input in this page that never reach the host window: they are sent to it,
// as a file preview's frame sends its own (preview-link-script.ts). ⌘/Ctrl++, - and 0 are the window menu's and reach the
// host without this. What the page used itself (defaultPrevented) is not for the host. A message's widget page takes no
// wheel at all: it sits in its list's scroller, and a wheel it does not use scrolls the list natively.
const pinch = (event: WheelEvent) => {
  if (!event.isTrusted || !event.ctrlKey || event.defaultPrevented) return;
  event.preventDefault();
  ipcRenderer.sendToHost('gugu-page-pinch', event.deltaY);
};
window.addEventListener('keydown', (event) => {
  if (messageView || event.defaultPrevented || event.isComposing || !(event.metaKey || event.ctrlKey) || event.altKey || event.key !== '=') return;
  event.preventDefault();
  ipcRenderer.sendToHost('gugu-page-zoom', 'zoomIn');
});
ipcRenderer.on(EXTENSION_BRIDGE_EVENT_CHANNEL, (_event: unknown, payload: ExtensionHostEvent) => {
  if (payload.type === 'context') {
    messageView = payload.context.widget !== undefined && !payload.context.modal;
    if (messageView) window.removeEventListener('wheel', pinch);
    else window.addEventListener('wheel', pinch, { passive: false });
  }
  events.deliver(payload);
});

/**
 * The members, from one table (`HOST_CALLS` / `HOST_EVENTS`): who has each is its `BRIDGE_VERBS` row (`only`) — the
 * background page is told so by main, and is drawn nowhere (no theme). The desktop answers every verb.
 */
const caller = process.argv.includes(BACKGROUND_PAGE_ARG) ? 'background' : 'page';
const members = hostMembers(caller, () => true, call, events.on);
const host = caller === 'background'
  ? { apiVersion: EXTENSION_API_VERSION, ...members }
  : {
      apiVersion: EXTENSION_API_VERSION,
      ...members,
      ...readPageTheme(),
      /** Only on the page `app_check` runs (摩擦单 F69): the runtime reports its counts here. */
      ...(process.argv.includes(CHECK_PAGE_ARG) ? { checkPage: { report: (counts: PageCounts): Promise<void> => call('checkCounts', counts) as Promise<void> } } : {}),
    };

/*
 * The sync port: main creates it on this page's first `files.open` and posts it here; it
 * goes on into the page's own world, where the runtime runs the provider over it. Frames on
 * it are file sync traffic only — main checks every one against what this page was granted.
 */
// Held until the runtime says it listens (SYNC_PORT_REQUEST), then handed over — in either order.
// Posted any earlier, a port reaches a window with nobody listening and is gone (摩擦单 F28).
let heldPort: MessagePort | null = null;
let portWanted = false;
const handOverPort = () => {
  if (!heldPort || !portWanted) return;
  window.postMessage(SYNC_PORT_WINDOW_MESSAGE, '*', [heldPort]);
  heldPort = null;
};
ipcRenderer.on(SYNC_PORT_CHANNEL, (event) => {
  heldPort = event.ports[0] ?? null;
  handOverPort();
});
window.addEventListener('message', (event) => {
  if (event.source !== window || event.data !== SYNC_PORT_REQUEST) return;
  portWanted = true;
  handOverPort();
});

/**
 * The theme this page loads in (`EXTENSION_THEME_CHANNEL`), asked before its first line runs: the runtime puts it on
 * `<html>` before the first paint. Main always answers; anything else is the wiring broken — loud, like the host's own
 * system languages (preload.ts), never a quiet fall back to the OS's colours (the very flash this is here to stop).
 */
function readPageTheme(): { theme: 'light' | 'dark'; themeColors?: Record<string, string> } {
  const answer = ipcRenderer.sendSync(EXTENSION_THEME_CHANNEL) as { theme?: unknown; themeColors?: Record<string, string> } | null;
  if (answer?.theme !== 'light' && answer?.theme !== 'dark') throw new Error(`main did not answer ${EXTENSION_THEME_CHANNEL} (got ${JSON.stringify(answer)})`);
  return { theme: answer.theme, ...(answer.themeColors ? { themeColors: answer.themeColors } : {}) };
}

contextBridge.exposeInMainWorld('__guguHost', host);
