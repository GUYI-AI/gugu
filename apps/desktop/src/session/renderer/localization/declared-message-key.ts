import { enUSMessages, type SessionMessageKey } from './messages';

/**
 * A message key a harness plugin declares (its startup notice, a version-gate hint, an error explanation). Plugins
 * live outside the renderer and have no catalog of their own, so they name a key of this one and the renderer
 * translates it. A declared key missing from the catalog is a plugin bug: fail loudly, never show the raw key.
 */
export function declaredMessageKey(key: string | null | undefined, what: string): SessionMessageKey | undefined {
  if (!key) return undefined;
  if (!Object.prototype.hasOwnProperty.call(enUSMessages, key)) {
    throw new Error(`${what} '${key}' is not present in the session message catalog`);
  }
  return key as SessionMessageKey;
}
