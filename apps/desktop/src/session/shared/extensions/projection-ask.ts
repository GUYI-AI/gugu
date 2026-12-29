/**
 * Something a page asks of its person. It goes to whoever is acting on the page from another screen, and nowhere else:
 * what the computer holding the page would have opened on its own screen is shown to the viewer, or not opened at all.
 */
export type ProjectionMenuItem =
  /** The viewer puts `text` on its own clipboard. */
  | { id: 'copy' | 'copy-link' | 'copy-image-url'; text: string }
  /** The page does it where it is. */
  | { id: 'open-link' | 'open-image' | 'reload' };
export type ProjectionAsk = { id: string } & (
  | { kind: 'alert' | 'confirm' | 'leave'; message: string; site: string }
  /** The page's right-click menu; the viewer puts it where it was pressed. */
  | { kind: 'menu'; items: ProjectionMenuItem[] }
  /** Only told: no box to choose a file or to print opens anywhere, and a download stays on the page's computer. */
  | { kind: 'file' }
  | { kind: 'print' }
  | { kind: 'download'; name: string }
  /** What the viewer copied or cut on the page, for the viewer's own clipboard; `null`: too much to carry there. */
  | { kind: 'copy'; text: string | null });

const TEXT = 16 * 1024;
/** More than this is not carried to a viewer's clipboard. */
export const PROJECTION_COPY_LENGTH = 256 * 1024;
const text = (value: unknown, max = TEXT): value is string => typeof value === 'string' && value.length <= max;
const COPIES = ['copy', 'copy-link', 'copy-image-url'] as const, DOES = ['open-link', 'open-image', 'reload'] as const;

function menuItems(items: unknown, bad: () => Error): ProjectionMenuItem[] {
  if (!Array.isArray(items) || items.length > 16) throw bad();
  return items.map((item: Record<string, unknown>): ProjectionMenuItem => {
    const copy = COPIES.find(one => one === item?.id);
    if (copy && text(item.text)) return { id: copy, text: item.text };
    const does = DOES.find(one => one === item?.id);
    if (does) return { id: does };
    throw bad();
  });
}

/** Snapshot every scalar, as for the other packets. */
export function projectionAsk(raw: unknown): ProjectionAsk {
  const value = raw as Record<string, unknown> | null;
  const bad = () => new Error('Invalid projection question');
  if (!value || typeof value !== 'object' || !text(value.id, 64) || !value.id) throw bad();
  const id = value.id;
  switch (value.kind) {
    case 'alert': case 'confirm': case 'leave':
      if (!text(value.message) || !text(value.site, 256)) throw bad();
      return { id, kind: value.kind, message: value.message, site: value.site };
    case 'menu': return { id, kind: 'menu', items: menuItems(value.items, bad) };
    case 'file': case 'print': return { id, kind: value.kind };
    case 'copy':
      if (value.text !== null && !text(value.text, PROJECTION_COPY_LENGTH)) throw bad();
      return { id, kind: 'copy', text: value.text };
    case 'download':
      if (!text(value.name, 512)) throw bad();
      return { id, kind: 'download', name: value.name };
    default: throw bad();
  }
}
