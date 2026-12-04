import { StringDecoder } from 'node:string_decoder';
import { describe, expect, it } from 'vitest';
import { ELIDED_PICTURE, PictureElider, readElidedPicture } from './picture-elider';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** A base64 run above the elision threshold, unique by its leading digits. */
function picture(seed: number): string {
  const turn = seed % 64;
  return String(seed).padStart(4, '0') + (ALPHABET.slice(turn) + ALPHABET.slice(0, turn)).repeat(1100);
}

/** Many pictures per read, both prefixes, a short `"data"` value, escapes and multi-byte text between them. */
function record(): { text: string; pictures: string[] } {
  const lines: string[] = [], pictures: string[] = [];
  for (let n = 0; n < 40; n++) {
    const claude = picture(n), codex = picture(n + 100);
    pictures.push(claude, codex);
    lines.push(JSON.stringify({ type: 'user', text: `第 ${n} 行 😀 a\\/b`, source: { type: 'base64', data: claude } }));
    lines.push(JSON.stringify({ kind: 'note', data: 'short' }));
    lines.push(`{"url":"data:image/png;base64,${codex}","note":"之后"}`);
  }
  return { text: lines.join('\n') + '\n', pictures };
}

/** As TailReader feeds it: fixed-size byte reads through a StringDecoder. */
function elide(bytes: Buffer, read: number): string {
  const elider = new PictureElider();
  elider.restart(0);
  const decoder = new StringDecoder('utf8');
  let out = '';
  for (let at = 0; at < bytes.length; at += read) out += elider.write(decoder.write(bytes.subarray(at, at + read)));
  return out + elider.write(decoder.end());
}

describe('PictureElider', () => {
  const { text, pictures } = record();
  const bytes = Buffer.from(text, 'utf8');

  it('records each picture at its byte offset in the record, however many share a read', () => {
    const out = elide(bytes, 8 * 1024 * 1024);
    const marks = out.split(ELIDED_PICTURE).slice(1).map((rest) => readElidedPicture(ELIDED_PICTURE + rest.slice(0, rest.search(/["\\,]/))));
    expect(marks).toHaveLength(pictures.length);
    marks.forEach((mark, index) => {
      expect(mark).toMatchObject({ chars: pictures[index].length, start: bytes.indexOf(pictures[index]), head: pictures[index].slice(0, 32) });
    });
  });

  it('passes the same text on whatever the read size', () => {
    const whole = elide(bytes, 8 * 1024 * 1024);
    for (const read of [1024 * 1024, 65_521, 997]) expect(elide(bytes, read)).toBe(whole);
  });
});
