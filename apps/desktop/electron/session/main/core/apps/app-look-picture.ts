import path from 'node:path';
import { BrowserWindow, type WebContents } from 'electron';
import { APP_RUNTIME_VERSION } from '@shared/extensions/app-runtime-protocol';
import type { AppPicture } from '@shared/extensions/app-picture';
import { log } from '@main/lib/logger';
import { appRuntimeDir } from './app-runtime-dir';

/**
 * Pictures of an App page as a person would see it, for the agent that wrote it (`html_preview` of a card) and for the
 * guide that shows the look (`guide_read apps/ui`).
 *
 * Taken off screen: the page's own hidden window, its width set through the DevTools protocol (device metrics — the
 * window is never resized or shown), touch at a phone's width so the touch sizes apply.
 * Small on purpose, every one of them goes into an agent's context: one CSS pixel per pixel, the page's top
 * PICTURE_MAX_HEIGHT, JPEG — about 30 KB and ~500 tokens each.
 *
 * The phone's picture is laid out the way the phone lays an App out: in a frame. On the phone an App's page is an
 * <iframe> as wide as the App's slot (GroupTabContent.tsx `PhoneAppFrame`, `w-full`; the width it is told is the frame's,
 * phoneAppHost.ts `layout.width`), and a document in a frame takes the frame's width — its own `<meta name="viewport">`
 * does nothing there. So the device is not emulated as a phone (`mobile: false`: no viewport line read, no 980 px
 * fallback), only its width and its touch (`(pointer: coarse)`, touch sizes). `mobile: true` drew a top-level page in a
 * phone's browser instead: one without a viewport line was laid out at 980 and shrunk to 412 — what no phone shows
 * (#7126).
 */
export interface PictureSize {
  width: number;
  /** A widget slot has a fixed manifest height, even if its content is shorter or scrolls. */
  height?: number;
  touch: boolean;
  says: string;
}
const PICTURE_MAX_HEIGHT = 900;
const PICTURE_QUALITY = 60;
/** Long enough for a re-layout and the fonts' swap, and ~15 animation frames with `keepPainting` on. */
const SETTLE_MS = 250;

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** What a screencast is asked for: its frames are only there to make the page draw, so as small as they come. */
const PAINT_ONLY = { format: 'jpeg', quality: 1, maxWidth: 16, maxHeight: 16, everyNthFrame: 1 } as const;
const painting = new WeakSet<WebContents>();

/**
 * Animation frames for a hidden page, as it gets them on screen (#7126). A window that was never shown gets none of its
 * own on Windows: only the one or two a resize forces and the few a capture does (Chole 10-12, 0 in 600 ms; three
 * pictures of four were the page 0–6 ms after its resize), so what moves by frames — a requestAnimationFrame loop, a
 * layout settling, an element's entrance — was pictured at its first step. macOS gives the same window ~60 a second. A
 * DevTools screencast asks the page for frames whatever its window does: ~15 in each picture's 250 ms on Windows and on
 * macOS alike (win-dev and mac1 10-12; an offscreen window gave Windows its ~15 too, but left macOS with 2–10).
 * Its frames are acknowledged and dropped. Detaching the debugger (`endPictures`) ends it.
 */
export async function keepPainting(contents: WebContents): Promise<void> {
  if (painting.has(contents)) return;
  const debug = contents.debugger;
  if (!debug.isAttached()) debug.attach('1.3');
  let warned = false;
  const ack = (_event: unknown, method: string, params: { sessionId?: number }) => {
    if (method !== 'Page.screencastFrame') return;
    // The next frame comes once this one is acknowledged. One that arrives as the page is let go has no one to answer;
    // one not answered while it is still attached stops the frames, and the pictures are back at their first step —
    // said once, in gugu's log.
    debug.sendCommand('Page.screencastFrameAck', { sessionId: params.sessionId }).catch((error: unknown) => {
      if (!debug.isAttached() || warned) return;
      warned = true;
      log.warn('App picture: a screencast frame was not acknowledged, so the hidden page may stop drawing', { message: error instanceof Error ? error.message : String(error) });
    });
  };
  debug.on('message', ack);
  try {
    await debug.sendCommand('Page.startScreencast', PAINT_ONLY);
  } catch (error) {
    debug.removeListener('message', ack);
    throw error;
  }
  debug.once('detach', () => {
    debug.removeListener('message', ack);
    painting.delete(contents);
  });
  painting.add(contents);
}

/** The page laid out at `size`, a picture's full height: its width, and touch at a phone's. */
export async function showAtSize(contents: WebContents, size: PictureSize): Promise<void> {
  const debug = contents.debugger;
  if (!debug.isAttached()) debug.attach('1.3');
  await debug.sendCommand('Emulation.setDeviceMetricsOverride', { width: size.width, height: size.height ?? PICTURE_MAX_HEIGHT, deviceScaleFactor: 1, mobile: false });
  await debug.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: size.touch, maxTouchPoints: size.touch ? 5 : 1 });
}

/**
 * One picture of what `contents` shows, at `size`: its top `maxHeight`. The page stays as it is otherwise; `endPictures`
 * lets it go.
 */
export async function pictureOf(contents: WebContents, size: PictureSize, label: string, maxHeight = PICTURE_MAX_HEIGHT): Promise<AppPicture> {
  const debug = contents.debugger;
  try {
    await keepPainting(contents);
  } catch (error) {
    // Pictures still, as they were before frames were asked for (a hidden window on Windows: its first step); said in
    // gugu's log — ❌ every picture lost to it.
    log.warn('An App page could not be kept drawing for its picture', { label, message: error instanceof Error ? error.message : String(error) });
  }
  await showAtSize(contents, size);
  const metrics = (height: number) =>
    debug.sendCommand('Emulation.setDeviceMetricsOverride', { width: size.width, height, deviceScaleFactor: 1, mobile: false });
  await delay(SETTLE_MS);
  const full: unknown = size.height ?? await contents.executeJavaScript('document.documentElement.scrollHeight', false);
  const height = size.height ?? Math.max(1, Math.min(maxHeight, typeof full === 'number' ? full : PICTURE_MAX_HEIGHT));
  if (height !== (size.height ?? PICTURE_MAX_HEIGHT)) {
    await metrics(height);
    await delay(SETTLE_MS);
  }
  const captured = await contents.capturePage(undefined, { stayHidden: true });
  if (captured.isEmpty()) throw new Error(`the page drew nothing to take a picture of (${label})`);
  // A display scaled past 100% is captured at its own scale (Windows at 150%: 660 px for 440 CSS px, 2.25 times the
  // pixels — Chole and win-dev 10-12): back to one CSS pixel per pixel.
  const image = captured.getSize().width > size.width ? captured.resize({ width: size.width, quality: 'better' }) : captured;
  return { label, mimeType: 'image/jpeg', data: image.toJPEG(PICTURE_QUALITY).toString('base64') };
}

/** Lets the page go back to its own size once the pictures are taken, and its screencast end (`keepPainting`). */
export function endPictures(contents: WebContents): void {
  if (!contents.isDestroyed() && contents.debugger.isAttached()) contents.debugger.detach();
}

let lookPicture: Promise<AppPicture> | null = null;
/**
 * The gallery is shown whole (it is 1424 px at 440 wide): its point is every piece, and an agent got only the top
 * 900 — no table, tabs, icons, time or empty state (acceptance, 10-05). One picture: ~60 KB, read once.
 */
const LOOK_PICTURE_MAX_HEIGHT = 1600;

/**
 * The picture of gugu's look (`gallery.html` of this build's runtime: every element, class and component, captioned
 * with its markup) — what `guide_read apps/ui` shows. Rendered from this build the first time it is asked for, so it is
 * never out of date with the look it shows; kept for the life of the process.
 */
export function lookGalleryPicture(): Promise<AppPicture> {
  lookPicture ??= takeLookPicture().catch((error: unknown) => {
    lookPicture = null;
    throw error;
  });
  return lookPicture;
}

async function takeLookPicture(): Promise<AppPicture> {
  const root = appRuntimeDir();
  if (!root) throw new Error('the App runtime is missing from this build');
  const win = new BrowserWindow({ show: false, width: 900, height: 700, webPreferences: { backgroundThrottling: false, sandbox: true } });
  try {
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    // `root` is what `/_gugu/` maps to: the runtime's files are under its version (`/_gugu/1/gallery.html`).
    await win.loadFile(path.join(root, APP_RUNTIME_VERSION, 'gallery.html'), { query: { theme: 'light' } });
    const picture = await pictureOf(win.webContents, { width: 440, touch: false, says: '440 wide' }, `gugu's look, runtime ${APP_RUNTIME_VERSION}: every element captioned with its markup, 440 wide, light`, LOOK_PICTURE_MAX_HEIGHT);
    return picture;
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}
