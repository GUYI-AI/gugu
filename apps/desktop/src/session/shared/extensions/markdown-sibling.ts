import { splitAbsolutePath } from '../preview/preview-url';

/** A relative link in Markdown. A path in a folder keeps that folder as its root. An absolute document
 * keeps its own directory as its root, including the slash or drive that identifies it on its computer. */
export function markdownSiblingPath(from: string, href: string): string | null {
  let path: string;
  try {
    path = decodeURIComponent(href.split(/[?#]/, 1)[0]!);
  } catch {
    return null;
  }
  if (!path || /^[\\/]|^[a-z][a-z\d+.-]*:/i.test(path) || path.includes('\0')) return null;
  const absolute = splitAbsolutePath(from);
  const parts = absolute ? [] : from.split('/').slice(0, -1);
  for (const part of path.split('/')) {
    if (part === '..') {
      if (parts.pop() === undefined) return null;
    } else if (part && part !== '.') parts.push(part);
  }
  if (!parts.length) return null;
  if (!absolute) return parts.join('/');
  return absolute.prefix + [...absolute.segments.slice(0, -1), ...parts].join('/');
}
