/**
 * A store fill's pictures (resume-tail): a picture's base64 is most of a large record. The reader's text arrives a read
 * at a time; a long base64 run right after `;base64,` (a Codex `data:` URL) or `"data":"` (a Claude image source) is
 * replaced, while still in those pieces, by `ELIDED_PICTURE` and its place in the record — it never becomes one JS
 * string. A filled-in turn stores that place; the picture is read back from the record when it is opened. JSON can
 * escape base64 characters, so offsets use the encoded bytes and the probes use decoded characters.
 */

/** An elided picture: `<chars>:<start>:<head>:<tail>` with `:<bytes>` when the JSON spelling is longer. */
export const ELIDED_PICTURE = '!gugu-elided:';
export type ElidedPicture = { chars: number; start: number; head: string; tail: string; bytes?: number };

/** Shorter runs are passed on as they are: a small picture costs little, and so does telling it from text. */
const MIN_PICTURE_CHARS = 64 * 1024;
/** As `record-images.ts` probes a picture's place. */
const PROBE_CHARS = 32;
const PREFIXES = [';base64,', '"data":"'];
const CARRY = Math.max(...PREFIXES.map((prefix) => prefix.length)) - 1;
const NOT_BASE64 = /[^A-Za-z0-9+/=]/;
const MARKER_PATTERN = String.raw`!gugu-elided:(\d+):(\d+):([A-Za-z0-9+/=]{32}):([A-Za-z0-9+/=]{32})(?::(\d+))?`;
const MARKER = new RegExp(MARKER_PATTERN, 'g');
const WHOLE_MARKER = new RegExp(`^${MARKER_PATTERN}$`);

export function readElidedPicture(data: string): ElidedPicture | null {
  if (!data.startsWith(ELIDED_PICTURE)) return null;
  const match = WHOLE_MARKER.exec(data);
  if (!match) return null;
  const [, length, offset, head, tail, encoded] = match;
  const chars = Number(length), start = Number(offset);
  const bytes = encoded === undefined ? chars : Number(encoded);
  if (!Number.isSafeInteger(chars) || chars < MIN_PICTURE_CHARS || !Number.isSafeInteger(start)
      || !Number.isSafeInteger(bytes) || bytes < chars || bytes > chars * 6) return null;
  return bytes === chars ? { chars, start, head, tail } : { chars, start, head, tail, bytes };
}

/** The original bytes removed from `text`. A line start lets position lookups verify each marker's offset. */
export function elidedBytes(text: string, lineStart?: number): number {
  if (!text.includes(ELIDED_PICTURE)) return 0;
  let bytes = 0;
  for (const match of text.matchAll(MARKER)) {
    const at = lineStart === undefined ? undefined : lineStart + Buffer.byteLength(text.slice(0, match.index), 'utf8') + bytes;
    if (at !== undefined && Number(match[2]) !== at) continue;
    bytes += Number(match[5] ?? match[1]) - match[0].length;
  }
  return bytes;
}

/** JSON spellings of base64 characters. Other escapes remain invalid base64. */
export function decodePictureData(text: string): string {
  if (!text.includes('\\')) return text;
  return text.replace(/\\(?:\/|u([0-9a-fA-F]{4}))/g, (_, hex: string | undefined) =>
    hex === undefined ? '/' : String.fromCharCode(Number.parseInt(hex, 16)));
}

/** A chunk of a quoted value, leaving an unfinished escape for the next read. */
function picturePart(data: string, start: number): { end: number; closed: boolean } {
  const special = /["\\]/g;
  special.lastIndex = start;
  for (let match = special.exec(data); match; match = special.exec(data)) {
    const at = match.index;
    if (match[0] === '"') return { end: at, closed: true };
    if (at + 1 === data.length) return { end: at, closed: false };
    if (data[at + 1] === 'u') {
      const hex = data.slice(at + 2, at + 6);
      if (/^[0-9a-fA-F]*$/.test(hex)) {
        if (hex.length < 4) return { end: at, closed: false };
        special.lastIndex = at + 6;
        continue;
      }
    }
    special.lastIndex = at + 2;
  }
  return { end: data.length, closed: false };
}

/** How many characters at the end of `text` begin one of `PREFIXES`. */
function prefixStartAtEnd(text: string): number {
  for (let length = Math.min(CARRY, text.length); length > 0; length--) {
    if (PREFIXES.some((prefix) => prefix.startsWith(text.slice(-length)))) return length;
  }
  return 0;
}

export class PictureElider {
  private mode: 'scan' | 'probe' | 'skip' = 'scan';
  /** A probe below the threshold still needs its original JSON spelling. */
  private held = '';
  /** A partial prefix or an unfinished JSON escape, both ASCII. */
  private carry = '';
  private at = 0;
  private runAt = 0;
  private runChars = 0;
  private runBytes = 0;
  private head = '';
  private tail = '';

  /** The text that follows starts at record byte `at` (a new read). */
  restart(at: number): void {
    this.mode = 'scan'; this.held = ''; this.carry = ''; this.at = at;
  }

  /** The record's next text. Returns what is passed on. */
  write(text: string): string {
    const base = this.at - this.carry.length;
    this.at += Buffer.byteLength(text, 'utf8');
    const data = this.carry + text;
    this.carry = '';
    let out = '';
    let i = 0;
    // Each prefix's next place at or after `i` (-1: none left in this text) and the bytes of `data` before `counted`:
    // both only move forward, so a read with many pictures is still scanned and measured once.
    const next = PREFIXES.map(() => -2);
    let counted = 0, countedBytes = 0;
    while (i < data.length) {
      if (this.mode === 'scan') {
        let found = -1, length = 0;
        for (let p = 0; p < PREFIXES.length; p++) {
          if (next[p] !== -1 && next[p] < i) next[p] = data.indexOf(PREFIXES[p], i);
          const hit = next[p];
          if (hit >= 0 && (found < 0 || hit < found)) { found = hit; length = PREFIXES[p].length; }
        }
        if (found < 0) {
          // Hold back only a tail that begins a prefix: a read ending in a whole line must be passed on whole.
          const keepFrom = Math.max(i, data.length - prefixStartAtEnd(data));
          this.carry = data.slice(keepFrom);
          return out + data.slice(i, keepFrom);
        }
        out += data.slice(i, found + length);
        i = found + length;
        countedBytes += Buffer.byteLength(data.slice(counted, i), 'utf8');
        counted = i;
        this.begin(base + countedBytes);
        continue;
      }
      const part = picturePart(data, i);
      out += this.consume(data.slice(i, part.end), part.closed);
      i = part.end;
      if (!part.closed) { this.carry = data.slice(i); return out; }
    }
    return out;
  }

  private begin(offset: number): void {
    this.mode = 'probe';
    this.runAt = offset;
    this.runChars = 0; this.runBytes = 0;
    this.head = ''; this.tail = '';
  }

  private consume(raw: string, closed: boolean): string {
    const decoded = decodePictureData(raw);
    if (this.mode === 'probe') {
      // Whether the run reaches the threshold is decided by its first characters: past them it is skipped unread.
      const probe = decoded.length > MIN_PICTURE_CHARS - this.runChars ? decoded.slice(0, MIN_PICTURE_CHARS - this.runChars) : decoded;
      const invalid = probe.search(NOT_BASE64);
      const validChars = invalid === -1 ? probe.length : invalid;
      if (this.runChars + validChars < MIN_PICTURE_CHARS) {
        this.held += raw;
        if (!closed && invalid === -1) { this.measure(raw, decoded); return ''; }
        return this.end(this.held);
      }
      this.mode = 'skip';
      this.held = '';
    }
    this.measure(raw, decoded);
    if (!closed) return '';
    const tail = NOT_BASE64.test(this.tail) ? this.head : this.tail;
    const encoded = this.runBytes === this.runChars ? '' : `:${this.runBytes}`;
    return this.end(`${ELIDED_PICTURE}${this.runChars}:${this.runAt}:${this.head}:${tail}${encoded}`);
  }

  private measure(raw: string, decoded: string): void {
    this.runBytes += Buffer.byteLength(raw);
    this.runChars += decoded.length;
    if (this.head.length < PROBE_CHARS) this.head = (this.head + decoded.slice(0, PROBE_CHARS)).slice(0, PROBE_CHARS);
    this.tail = (this.tail + decoded.slice(-PROBE_CHARS)).slice(-PROBE_CHARS);
  }

  private end(data: string): string {
    this.mode = 'scan';
    this.held = '';
    return data;
  }
}
