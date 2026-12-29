/**
 * @@@short-partitions - A partition is the folder userData/Partitions/<name>. Chromium nests up to 131 characters under it
 * (Service Worker\CacheStorage\…) and Windows allows a path 259, so a name stays within 33 characters: an account or a
 * session is 12 hex digits in it, another id itself up to 16 characters.
 */

/** FNV-1a, 64 bits, cut to 12 hex digits: the same in the window and the page. Not a secret's hash. */
export function shortId(id: string): string {
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(id)) hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  return hash.toString(16).padStart(16, '0').slice(0, 12);
}

/** An id a person or an App chose: itself while it is short enough to read. */
export const shortName = (id: string): string => id.length <= 16 ? id : shortId(id);
