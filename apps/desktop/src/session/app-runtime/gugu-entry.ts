// @@@engine-floor - first, so the App page's own code finds the APIs it calls on engines below them.
import '../../lib/engine-polyfills';
import { loadOnce } from '../../lib/loadOnce';
import { applyThemeColors } from './theme-colors';
import {
  APP_RUNTIME_CODEMIRROR_MODULE,
  APP_RUNTIME_FILES_MODULE,
  APP_RUNTIME_MARKDOWN_MODULE,
  APP_RUNTIME_PREFIX,
  APP_RUNTIME_UI_CSS,
  APP_RUNTIME_UI_JS,
  noPageDialog,
  PAGE_DIALOGS,
} from '@shared/extensions/app-runtime-protocol';
import { createGugu } from './create-gugu';
import { framedHost } from './framed-host';
import { backgroundHost } from './background-host';
import type { GuguHost } from './host';

/**
 * `/_gugu/<ver>/gugu.js` — the first script of every App page (the host puts it there,
 * `injectAppRuntime`). It builds `window.gugu`.
 *
 * Why the runtime and not the preload builds it: an open file is a live Y.Doc and a live
 * editor binding, and both have to sit in the App's own JS world. Whatever crosses
 * contextBridge is copied, so the preload can only hand over the host bridge
 * (`__guguHost`); everything with state is built here, beside the App.
 *
 * Small on purpose. The open-file runtime (Yjs, the provider), the editor and the markdown rendering load on first use.
 */

type FilesModule = typeof import('./files-entry');
type CodemirrorModule = typeof import('./codemirror-entry');
type MarkdownModule = typeof import('./markdown-entry');

declare global {
  interface Window {
    __guguHost?: GuguHost;
  }
}

function install(): void {
  withoutPageDialogs();
  // The desktop preload's bridge; in an iframe of the outer gugu page (the phone), postMessage.
  const raw = window.__guguHost ?? (window.__guguBackgroundPost ? backgroundHost() : window.parent !== window ? framedHost() : undefined);
  // A page with no host is not an App surface. Loud: a gugu that half-exists is worse.
  if (!raw) throw new Error('gugu: this page has no host bridge');
  // The theme before the look (ui.css picks its palette by it): the first paint is in it, not in the OS's. ui.js follows
  // the context from here on.
  if (raw.theme) document.documentElement.dataset.guguTheme = raw.theme;
  applyThemeColors(raw.themeColors);
  const gugu = createGugu(raw as GuguHost & Record<string, unknown>, {
    files: loadOnce(() => import(/* @vite-ignore */ runtimeUrl(APP_RUNTIME_FILES_MODULE)) as Promise<FilesModule>),
    codemirror: () => import(/* @vite-ignore */ runtimeUrl(APP_RUNTIME_CODEMIRROR_MODULE)) as Promise<CodemirrorModule>,
    markdown: () => import(/* @vite-ignore */ runtimeUrl(APP_RUNTIME_MARKDOWN_MODULE)) as Promise<MarkdownModule>,
  });
  Object.defineProperty(window, 'gugu', { value: gugu, enumerable: true, configurable: false, writable: false });
  reportUncaught(gugu.reportError as (message: string) => Promise<unknown>);
  // After a page/Markdown handler: a link it already took must not open a second time.
  window.addEventListener('click', (event) => {
    if (!event.isTrusted || event.defaultPrevented || typeof gugu.openLink !== 'function') return;
    const anchor = (event.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
    if (!anchor || !/^gugu(?:-[a-z0-9-]+)?:$/i.test(anchor.protocol) || anchor.protocol === location.protocol) return;
    event.preventDefault();
    void (gugu.openLink as (url: string) => Promise<unknown>)(anchor.href).catch((error: unknown) =>
      (gugu.reportError as (message: string) => Promise<unknown>)(error instanceof Error ? error.message : String(error)));
  });
  writeLook();
}

/**
 * Absolute, against the page's own address, and kept out of the bundler's sight (served by the host, not bundled):
 * on the phone this script is a no-cors classic script of an opaque-origin frame, whose base URL is about:blank —
 * a bare `/_gugu/…` would not resolve.
 */
function runtimeUrl(path: string): string {
  return new URL(path, location.href).href;
}

/**
 * The host's look (ui.css: every rule in `@layer gugu`, so anything the App writes wins) and its elements (ui.js), put
 * into the page right after this script: written into the parser's stream, so they come before the App's own
 * `<style>` / `<link>`, the App's first paint already has them (a stylesheet added by the DOM would not hold the first
 * paint back), and ui.js runs before the App's own scripts with `window.gugu` already there.
 */
function writeLook(): void {
  const css = runtimeUrl(APP_RUNTIME_UI_CSS);
  const js = runtimeUrl(APP_RUNTIME_UI_JS);
  if (document.readyState === 'loading') {
    document.write(`<link rel="stylesheet" href="${css}"><script src="${js}"></script>`);
    return;
  }
  // Not from the parser (the host always puts this script first; this is only a page that loaded it late): first in <head>.
  const link = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: css });
  const script = Object.assign(document.createElement('script'), { src: js });
  document.head.prepend(link, script);
}

/**
 * 摩擦单 F96: `alert` / `confirm` / `prompt` throw, saying what to do instead (`noPageDialog`, the sentence
 * `app_install`'s diagnostics say too). Before, on the desktop `alert` / `confirm` put up a dialog that stops the page and
 * `prompt` threw Electron's own words; in the phone's frame they did nothing. Thrown, an App's call is its error like any other
 * (below): recorded, and its slot shows it. Set before any script of the App's own runs; an App that defines its own
 * `alert` (a toast of its own) is free to — what is gone is only the dialog that stops the page.
 */
function withoutPageDialogs(): void {
  for (const name of PAGE_DIALOGS) {
    window[name] = () => {
      throw new Error(noPageDialog(name));
    };
  }
}

/** For a runtime error, locate the App's calling frame outside `/_gugu/`. */
// F96: runtime failures such as a refused gugu.files call show gugu.js:1; find the App line its author can fix.
function appFrameOf(error: unknown): { file: string; line: number } | null {
  const stack = (error as { stack?: unknown } | null)?.stack;
  if (typeof stack !== 'string') return null;
  for (const match of stack.matchAll(/((?:gugu-ext|https?|file):\/\/[^\s()]+?):(\d+):\d+/g)) {
    if (!match[1]!.includes(APP_RUNTIME_PREFIX)) return { file: match[1]!, line: Number(match[2]) };
  }
  return null;
}

interface UncaughtErrorEvent extends ErrorEvent { readonly error: unknown }
interface UncaughtRejectionEvent extends PromiseRejectionEvent { readonly reason: unknown }
const fileName = (url: string) => url.slice(url.lastIndexOf('/') + 1);

/** F63: Record each distinct uncaught App error once, where the slot and an agent working the page can read it. */
// When error and unhandled rejection events stayed silent, the App's broken 「提交」 looked healthy to its author.
function reportUncaught(report: (message: string) => Promise<unknown>): void {
  const said = new Set<string>();
  const say = (message: string) => {
    if (said.has(message) || said.size >= 20) return;
    said.add(message);
    report(message.slice(0, 500)).catch(() => undefined);
  };
  const described = (thrown: unknown, fallback: string) => {
    const error = thrown as { name?: unknown; message?: unknown } | null;
    return error && typeof error === 'object' && typeof error.message === 'string' ? `${String(error.name ?? 'Error')}: ${error.message}` : fallback;
  };
  window.addEventListener('error', (event: UncaughtErrorEvent) => {
    // Not an exception: a ResizeObserver callback changed the layout, and the browser delivers the rest in the next frame.
    if (event.error === null && event.message.startsWith('ResizeObserver loop ')) return;
    const thrownAt = event.filename ? { file: event.filename, line: event.lineno } : null;
    // Thrown in the runtime's own file: the App's line that called it instead (below).
    const at = thrownAt?.file.includes(APP_RUNTIME_PREFIX) ? (appFrameOf(event.error) ?? thrownAt) : thrownAt;
    const where = at ? ` (${fileName(at.file)}:${at.line})` : '';
    say(`Uncaught ${described(event.error, event.message)}${where}`);
  });
  window.addEventListener('unhandledrejection', (event: UncaughtRejectionEvent) => {
    say(`Unhandled rejection: ${described(event.reason, String(event.reason))}`);
  });
  // A script or style sheet that cannot load — app.js importing a ./glue.js the bundle lacks: a blank page that
  // said nothing (App作用域 10-05) — fires a plain `error` on its element that does not bubble: heard on its way down, or not at all.
  window.addEventListener(
    'error',
    ({ target }) => {
      const script = target instanceof HTMLScriptElement;
      const url = script ? target.src : target instanceof HTMLLinkElement && target.rel === 'stylesheet' ? target.href : null;
      if (url === null) return;
      const name = url ? fileName(url) : 'a module script of the page';
      say(`Could not load ${name}${script ? ' (or a module it imports): it did not run' : ''}. Is a file missing from the App?`);
    },
    true,
  );
}

install();
