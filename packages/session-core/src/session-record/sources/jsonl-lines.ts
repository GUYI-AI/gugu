/** Complete lines read, each with the file position of its first byte (`RecordImageRef` records positions by it). */
export type LineSink = ((lines: string[], offsets: number[]) => void) & {
  /** Complete original bytes, including LF and skipped blank lines, borrowed until the callback returns. */
  onBytes?: (bytes: Buffer, position: number) => void;
};

/**
 * JSONL bytes → complete lines, split on the newline byte before any decoding.
 *
 * A newline byte (0x0A) never occurs inside a multi-byte UTF-8 character, so splitting the bytes first gives the lines
 * the decoded text would, and each line is decoded once, whole: a character cut by a read never reaches the decoder
 * in two halves. Line positions are byte positions in the stream, counted, never measured back from decoded text.
 * A line holding only whitespace is skipped, its bytes still counted.
 */
export class JsonlLines {
  /** Bytes of the line not complete yet, in the order read. */
  private carry: Buffer[] = [];
  private carryBytes = 0;

  /** @param lineOffset the position of the next line's first byte: just after the last newline handed over. */
  constructor(public lineOffset = 0, private readonly onBytes?: LineSink['onBytes']) {}

  /** Bytes read since the last newline: a line not complete yet. */
  get pendingBytes(): number {
    return this.carryBytes;
  }

  /** Starts over at `lineOffset`, forgetting a line not complete yet. */
  reset(lineOffset = 0): void {
    this.carry = [];
    this.carryBytes = 0;
    this.lineOffset = lineOffset;
  }

  /** The next bytes of the stream; hands `sink` the lines they complete. `chunk` may be reused by the caller after. */
  push(chunk: Uint8Array, sink: LineSink): void {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    const lines: string[] = [];
    const offsets: number[] = [];
    let start = 0;
    for (let end = bytes.indexOf(10); end !== -1; start = end + 1, end = bytes.indexOf(10, start)) {
      let text: string;
      let length = end - start;
      if (this.carryBytes) {
        this.carry.push(bytes.subarray(start, end + 1));
        length += this.carryBytes;
        const line = Buffer.concat(this.carry, length + 1);
        this.onBytes?.(line, this.lineOffset);
        text = line.toString('utf8', 0, length);
        this.carry = [];
        this.carryBytes = 0;
      } else {
        this.onBytes?.(bytes.subarray(start, end + 1), this.lineOffset);
        text = bytes.toString('utf8', start, end);
      }
      if (hasContent(text)) {
        lines.push(text);
        offsets.push(this.lineOffset);
      }
      this.lineOffset += length + 1;
    }
    if (start < bytes.length) {
      // Copied: the caller reads its next bytes into the same buffer.
      this.carry.push(Buffer.from(bytes.subarray(start)));
      this.carryBytes += bytes.length - start;
    }
    if (lines.length) sink(lines, offsets);
  }
}

/** `text.trim() !== ''`, without the copy for a line that starts with a visible ASCII character (every JSON line). */
function hasContent(text: string): boolean {
  const first = text.charCodeAt(0);
  return (first > 0x20 && first < 0x7f) || text.trim().length > 0;
}
