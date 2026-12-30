import type { Rectangle, WebContents } from 'electron';

/** An App page in a view of its own: the Gugu window drawing it, and its box there in that window's CSS pixels. */
export type ViewPageHost = { host: WebContents; box: Rectangle };

let find: (contents: WebContents) => ViewPageHost | null = () => null;

export function setViewPageHosts(finder: (contents: WebContents) => ViewPageHost | null): void {
  find = finder;
}

/** What a `<webview>`'s `hostWebContents` and element box say, for a page held in a view (@@@app-page-view). */
export function viewPageHost(contents: WebContents): ViewPageHost | null {
  return find(contents);
}

/** The webContents drawing this embedded page, a `<webview>` or a view of its own; null for a page nobody embeds. */
export function embedderOf(contents: WebContents): WebContents | null {
  return contents.hostWebContents ?? find(contents)?.host ?? null;
}
