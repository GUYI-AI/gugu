import type { WebContents } from 'electron';

/**
 * @@@page-leaving - doing again what a page stopped to ask about
 *
 * Electron answers a page's "leave this page?" at once, before anyone can be asked, so the page stays and its person
 * or agent is asked afterwards (browser-page-dialogs.ts). Leaving is then the same step once more:
 * - what the app did (an address, a reload, a step in the history) is done again from here;
 * - what the page did (a link, a form, a script) is done again in the page, never as a load of ours: a page may not
 *   open every address we may.
 */
const asked = new WeakMap<WebContents, () => unknown>();

/** The app is about to move this page by `go`. */
export function mayLeave(contents: WebContents, go: () => unknown): void { asked.set(contents, go); }
/** `go` came to its end, whatever that was. Without `go`: the page is on its way somewhere. */
export function leavingEnded(contents: WebContents, go?: () => unknown): void {
  if (!go || asked.get(contents) === go) asked.delete(contents);
}
export function leavePage<T>(contents: WebContents, go: () => T): T {
  mayLeave(contents, go);
  return go();
}

const WORLD = 992;
const run = (contents: WebContents, code: string, gesture = false) => contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code }], gesture);

// `navigate` comes in the same turn as the `beforeunload` it leads to, and not at all for what the app does. When the page
// itself goes back or forward it comes only after the page was let go: where to is not known then, and the page stays unasked.
const WATCH = `{
  let next;
  navigation.addEventListener('navigate', ({ destination, navigationType, formData, sourceElement }) => {
    if (destination.sameDocument) return;
    const link = sourceElement?.closest('a, area'), form = sourceElement?.form ?? sourceElement;
    next = { url: destination.url, type: navigationType, formData, enctype: form?.enctype, rel: link?.rel, referrerPolicy: link?.referrerPolicy };
    setTimeout(() => { next = undefined; });
  });
  addEventListener('beforeunload', () => { globalThis.leaving = { step: next, at: Date.now() }; });
}`;
const take = (now: number) => `globalThis.held = globalThis.leaving?.step; (({ step, at = 0 } = {}) => Math.abs(${now} - at) > 1000 ? '' : step ? 'page' : 'app')(globalThis.leaving)`;
// Elements of our own, outside the document: the page's click and submit handlers do not run a second time. `_self`: the
// page's `<base target>` may send its links to a new tab.
const AGAIN = `{
  const { url, type, formData, enctype, rel, referrerPolicy } = held, make = (tag, set) => Object.assign(document.createElement(tag), set);
  if (formData) {
    const form = make('form', { method: 'post', action: url, enctype, target: '_self', hidden: true });
    for (const [name, value] of formData) {
      const field = make('input', { name });
      if (typeof value === 'string') Object.assign(field, { type: 'hidden', value });
      else {
        const files = new DataTransfer();
        files.items.add(value);
        Object.assign(field, { type: 'file', files: files.files });
      }
      form.append(field);
    }
    document.documentElement.append(form);
    HTMLFormElement.prototype.submit.call(form);
    form.remove();
  } else if (type === 'replace') location.replace(url);
  else if (type === 'reload') location.reload();
  else make('a', { href: url, target: '_self', rel: rel ?? '', referrerPolicy: referrerPolicy ?? '' }).click();
}`;

/** Whatever the page was told to do before this has begun, or never will. */
export const leavingBegun = (contents: WebContents): Promise<unknown> => run(contents, 'new Promise(done => setTimeout(done))');

export const watchLeaving = (contents: WebContents): Promise<unknown> => run(contents, WATCH);

/** How to do again what the page just asked about. Nothing when a frame inside the page asked: the page itself goes nowhere. */
export async function leavingAgain(contents: WebContents): Promise<(() => unknown) | undefined> {
  const go = asked.get(contents), now = Date.now();
  leavingEnded(contents);
  const from = await run(contents, take(now));
  return from === 'page' ? () => run(contents, AGAIN, true) : from === 'app' ? go : undefined;
}
