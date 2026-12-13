import { EMPTY_FRAME, readInputTokens, type InputFrame, type InputToken } from './terminal-input-tokens';

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/**
 * The line a person is typing into an agent's terminal and has not submitted, read only from the bytes they send
 * (rule 2 in `terminal-input.ts`; only that file uses this).
 *
 * It is kept as the text itself while that is known exactly. Anything whose effect on the line is not certain makes
 * the line *unknown*, and an unknown line counts as a draft until it ends for certain. Every mistake therefore leans
 * towards "there is a draft": a message waits rather than being typed into text that is still there.
 */
export class DraftLine {
  private text = '';
  private unknown = false;
  private frame: InputFrame = EMPTY_FRAME;

  /** A draft, or a sequence of the person's still arriving in pieces: either way nothing may be typed in now. */
  get open(): boolean {
    return this.unknown || this.text.length > 0 || this.frame.carry !== '' || this.frame.inPaste;
  }

  /** Follow one write of the person's. */
  follow(data: string): void {
    const { tokens, frame } = readInputTokens(data, this.frame);
    this.frame = frame;
    for (const token of tokens) this.apply(token);
  }

  private apply(token: InputToken): void {
    switch (token.kind) {
      case 'text':
        if (!this.unknown) this.text += token.text;
        return;
      case 'submit':
      case 'interrupt':
      case 'lone-esc':
        this.end();
        return;
      case 'kill-line':
        this.killLine();
        return;
      case 'backspace':
        this.backspace();
        return;
      case 'edit':
        this.unknown = true;
        return;
      case 'report':
        return;
    }
  }

  private end(): void {
    this.text = '';
    this.unknown = false;
  }

  /** From the known end of a one-line draft Ctrl-U (also what Cmd-Backspace sends) clears it; with several lines only the cursor's line goes. */
  private killLine(): void {
    if (this.unknown) return;
    // xterm turns every line break inside a bracketed paste (LF, CRLF, CR) into CR; a typed Ctrl-J is LF.
    if (/[\r\n]/.test(this.text)) this.unknown = true;
    else this.end();
  }

  /** Certain only at the end of a known line, deleting a grapheme of one code point. */
  private backspace(): void {
    if (this.unknown || this.text === '') return;
    let last = '';
    for (const { segment } of graphemes.segment(this.text)) last = segment;
    if ([...last].length === 1) this.text = this.text.slice(0, -last.length);
    else this.unknown = true;
  }
}
