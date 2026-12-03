// Copied from OpenMausBot (https://github.com/milind-soni/OpenMausBot, Apache-2.0), shared/grok-import.ts at
// Adapted from shared/grok-import.ts at c92fe04905bc91ab85f3ff93358b9b59d2ce1304 (Apache-2.0).
import { redactSecretsInText } from "./redact";

/** One line of plain text: control and separator characters become spaces (a scan, as in bot-profile.ts). */
export function oneLine(value: string): string {
  let out = "";
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    out += code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029 ? " " : ch;
  }
  return out.replace(/\s+/g, " ").trim();
}
export const clip = (value: string, max: number) => (value.length <= max ? value : `${value.slice(0, max - 1).trimEnd()}…`);

// Kept from the same file's package plan, unchanged apart from `export`: names, the server address check and the
// memory notes.
export const slug = (value: string, max: number) =>
  value.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, max).replace(/-+$/, "");

export function uniqueSlug(value: string, fallback: string, taken: Set<string>, max = 64): string {
  const base = slug(value, max - 3) || fallback;
  let candidate = base;
  for (let n = 2; taken.has(candidate); n += 1) candidate = `${base}-${n}`;
  taken.add(candidate);
  return candidate;
}

/** FNV-1a: a short stable suffix and colour pick, not a security boundary. */
export function shortHash(value: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) hash = Math.imul(hash ^ value.charCodeAt(i), 0x01000193) >>> 0;
  return hash;
}


/** A path segment this long and mixed reads as a key: such an address cannot be carried without carrying the key. */
const KEY_LIKE_SEGMENT = /^(?=.*\d)(?=.*[a-zA-Z])[A-Za-z0-9_-]{24,}$/;

/** A remote server address with any key taken out, or null when it can't be carried without one. `https` only: a Bot's
 * export has no business pointing at this computer or at a plain-text address. */
export function serverAddress(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  url.username = "";
  url.password = "";
  url.search = '';
  url.hash = '';
  const text = url.toString();
  const redactedEarlier = /«redacted|%C2%ABredacted/i.test(text);
  return redactedEarlier || redactSecretsInText(text) !== text || url.pathname.split("/").some((part) => KEY_LIKE_SEGMENT.test(part)) ? null : text;
}

