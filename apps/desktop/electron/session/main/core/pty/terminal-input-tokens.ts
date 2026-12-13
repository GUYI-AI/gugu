/**
 * What a person's terminal input is made of, as far as their unsubmitted line goes (`draft-line.ts`). Only
 * `terminal-input.ts` reads a person's input through this.
 *
 * - `text`: printable characters (and a newline) typed into the line, or the content of a bracketed paste.
 * - `submit` (Enter), `interrupt` (Ctrl-C), `lone-esc`: the line ends.
 * - `kill-line` (Ctrl-U): deletes back to the start of the cursor's line.
 * - `backspace`: one character before the cursor goes.
 * - `report`: the terminal's own reports (cursor position, modes, device attributes, colours — e.g. its answers
 *   to the queries a TUI makes at startup), focus and SGR mouse reports. They do not touch the line.
 * - `edit`: any other key — cursor and history keys, Delete, Ctrl-W, Alt+key, Tab, other control keys. What it
 *   did to the line is not known.
 *
 * Framing: a key is one write (xterm sends each key, report and paste as one event), so a write that is exactly
 * ESC is the Esc key and ESC plus one character is an Alt key. A sequence that starts inside a write but does not
 * finish there — a report or a paste terminator cut across two writes — is carried into the next write
 * (`InputFrame.carry`) instead of being read as keys.
 */
export type InputToken =
  | { kind: 'text'; text: string }
  | { kind: 'submit' | 'interrupt' | 'lone-esc' | 'kill-line' | 'backspace' | 'report' | 'edit' };

/** What one write leaves open for the next: an unfinished sequence, and whether a bracketed paste is open. */
export type InputFrame = { carry: string; inPaste: boolean };

export const EMPTY_FRAME: InputFrame = { carry: '', inPaste: false };

const ESC = '\x1b';
const PASTE_START = '\x1b[200~';
const PASTE_END = '\x1b[201~';

const CONTROL_KEYS: Record<string, InputToken['kind']> = {
  '\r': 'submit',
  '\x03': 'interrupt',
  '\x15': 'kill-line',
  '\x7f': 'backspace',
  '\b': 'backspace',
};

/** A CSI the terminal sends by itself, or a focus / SGR mouse report. */
function isReport(params: string, final: string): boolean {
  if (final === 'R' || final === 'c' || final === 'y' || final === 'n') return true;   // position, attributes, modes, status
  if (final === 'I' || final === 'O') return params === '';                           // focus in / out
  return (final === 'M' || final === 'm') && params.startsWith('<');                  // SGR mouse
}

type Read = { token: InputToken; next: number } | { incomplete: true };

function readCsi(data: string, i: number): Read {
  let end = i + 2;
  while (end < data.length && !/[@-~]/.test(data[end])) end += 1;
  if (end >= data.length) return { incomplete: true };
  return { token: { kind: isReport(data.slice(i + 2, end), data[end]) ? 'report' : 'edit' }, next: end + 1 };
}

/** OSC / DCS / APC / PM: a string up to BEL or ST, e.g. a colour report `ESC ] 10 ; rgb:… ESC \`. */
function readString(data: string, i: number): Read {
  const bel = data.indexOf('\x07', i + 2);
  const st = data.indexOf(`${ESC}\\`, i + 2);
  const next = Math.min(bel === -1 ? Infinity : bel + 1, st === -1 ? Infinity : st + 2);
  return next === Infinity ? { incomplete: true } : { token: { kind: 'report' }, next };
}

/** An escape sequence starting at `i` (`data[i]` is ESC, not a whole-write key). */
function readEscape(data: string, i: number): Read {
  const lead = data[i + 1];
  if (lead === undefined) return { incomplete: true };
  if (lead === '[') return readCsi(data, i);
  if (lead === ']' || lead === 'P' || lead === '_' || lead === '^') return readString(data, i);
  if (lead === 'O') return i + 2 < data.length ? { token: { kind: 'edit' }, next: i + 3 } : { incomplete: true };
  return { token: { kind: 'edit' }, next: i + 2 };                                     // Alt+key
}

/** One character outside any escape sequence. */
function readCharacter(char: string): InputToken {
  const control = CONTROL_KEYS[char];
  if (control) return { kind: control } as InputToken;
  if (char === '\n' || char >= ' ') return { kind: 'text', text: char };
  return { kind: 'edit' };
}

/** The length of the longest end of `data` that could be the start of a cut paste terminator. */
function cutTerminator(data: string): number {
  for (let n = Math.min(PASTE_END.length - 1, data.length); n > 0; n -= 1) {
    if (PASTE_END.startsWith(data.slice(-n))) return n;
  }
  return 0;
}

/** Inside a bracketed paste: its content up to the terminator, or all of it with a cut terminator carried. */
function readPaste(data: string, i: number, tokens: InputToken[]): { next: number; frame?: InputFrame } {
  const end = data.indexOf(PASTE_END, i);
  if (end !== -1) {
    tokens.push({ kind: 'text', text: data.slice(i, end) });
    return { next: end + PASTE_END.length };
  }
  const rest = data.slice(i);
  const cut = cutTerminator(rest);
  tokens.push({ kind: 'text', text: rest.slice(0, rest.length - cut) });
  return { next: data.length, frame: { carry: rest.slice(rest.length - cut), inPaste: true } };
}

/** A write that is one key on its own: Esc, or Alt with one character. */
function wholeKey(data: string): InputToken | undefined {
  if (data === ESC) return { kind: 'lone-esc' };
  if (data.length === 2 && data[0] === ESC) return { kind: 'edit' };
  return undefined;
}

/** The tokens in one write, given what the write before left open. */
export function readInputTokens(write: string, frame: InputFrame): { tokens: InputToken[]; frame: InputFrame } {
  const key = frame.carry === '' && !frame.inPaste ? wholeKey(write) : undefined;
  if (key) return { tokens: [key], frame: EMPTY_FRAME };
  const data = frame.carry + write;
  const tokens: InputToken[] = [];
  let inPaste = frame.inPaste;
  let i = 0;
  while (i < data.length) {
    if (inPaste) {
      const read = readPaste(data, i, tokens);
      if (read.frame) return { tokens, frame: read.frame };
      inPaste = false;
      i = read.next;
    } else if (data[i] === ESC) {
      if (data.startsWith(PASTE_START, i)) {
        inPaste = true;
        i += PASTE_START.length;
        continue;
      }
      const read = readEscape(data, i);
      if ('incomplete' in read) return { tokens, frame: { carry: data.slice(i), inPaste: false } };
      tokens.push(read.token);
      i = read.next;
    } else {
      const char = String.fromCodePoint(data.codePointAt(i)!);
      tokens.push(readCharacter(char));
      i += char.length;
    }
  }
  return { tokens, frame: { carry: '', inPaste } };
}
