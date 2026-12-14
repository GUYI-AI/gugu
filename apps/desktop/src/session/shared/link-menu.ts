import type { ContentMenuEntry } from './content-context-menu';

type LinkMenuAction = 'open-link' | 'open-link-system' | 'copy-link';
interface LinkMenuLabels { openInApp: string; openInSystem: string; copyLink: string }

/** A link the link menu is for: a web page (other schemes keep the surface's own handling). */
export function isWebLink(url: string | null | undefined): url is string {
  return !!url && /^https?:\/\//i.test(url.trim());
}

/**
 * @@@link-menu — the one set of rows a right-clicked web link offers, in every menu that has a link under the pointer
 * (file previews, App pages, terminals, the in-app browser's own pages; a message's are the same rows,
 * components/chat/messageActionItems.ts): open it in Gugu's browser, open it in the system browser, copy it. A menu holds
 * only what a click cannot do: where the link's click already opens it (`clickOpens`), there is no Open row. Each surface
 * says what "open in Gugu's browser" means for it.
 */
export function linkMenuEntries(labels: LinkMenuLabels, run: (action: LinkMenuAction) => void | Promise<void>, { clickOpens = false } = {}): ContentMenuEntry[] {
  return [
    ...(clickOpens ? [] : [{ id: 'open-link', label: labels.openInApp, click: () => run('open-link') }]),
    { id: 'open-link-system', label: labels.openInSystem, click: () => run('open-link-system') },
    { id: 'copy-link', label: labels.copyLink, click: () => run('copy-link') },
  ];
}
