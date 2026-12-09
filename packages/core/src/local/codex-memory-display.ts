/** Codex app-server's MemoryCitation is provider-private. This projection emits text and a
 * count only: locations, notes and thread identifiers are never link targets or UI input.
 * Grammar: openai/codex codex-rs/memories/read/src/citations.rs. */
const TAG = '<oai-mem-citation';
const CLOSE = '</oai-mem-citation>';
const MAX_BODY = 64 * 1024;
type ReadStep = { end: number; text: string };

export function codexMemoryEntryCount(citation: unknown): number | undefined {
  const entries = (citation as { entries?: unknown } | null)?.entries;
  if (!Array.isArray(entries)) return undefined;
  return entries.filter(e => e && typeof e.path === 'string' && e.path.trim()
    && Number.isSafeInteger(e.lineStart) && e.lineStart >= 0
    && Number.isSafeInteger(e.lineEnd) && e.lineEnd >= e.lineStart && typeof e.note === 'string').length;
}

function countEntries(body: string): number {
  const section = /<citation_entries>([\s\S]*?)<\/citation_entries>/.exec(body)?.[1];
  if (!section) return 0;
  return section.split('\n').filter(line => {
    const entry = /^(.+):(\d+)-(\d+)\|note=\[.*\]$/.exec(line.trim());
    return entry && !!entry[1]!.trim() && Number.isSafeInteger(+entry[3]!) && +entry[3]! >= +entry[2]!;
  }).length;
}

/** Each assistant item has an independent stream. Retain split delimiters, never buffer
 * the answer, and bound private bytes used to count references from older native records. */
export class CodexReplyDisplay {
  private carry = '';
  private depth = 0;
  private literal = false;
  private body: string | null = '';
  private count = 0;
  private lineStart = true;
  private indent = 0;
  private fence = '';
  private inline = '';

  push(chunk: string, final = false): string {
    const input = this.carry + chunk;
    this.carry = '';
    if (!this.depth && !/[<`~\n]/.test(input)) {
      if (this.lineStart) {
        this.indent += input.length;
        this.lineStart = this.indent <= 3 && /^ *$/.test(input);
      }
      return input;
    }
    let out = '';
    for (let at = 0; at < input.length;) {
      const c = input[at]!;
      const step = this.readTag(input, at, final)
        ?? (this.depth ? this.readPrivate(input, at, final) : this.readMarkdown(input, at, final));
      if (step) {
        out += step.text;
        at = step.end;
      } else {
        this.noteProse(c);
        out += c;
        at++;
      }
    }
    return out;
  }

  private defer(text: string, end: number): ReadStep {
    this.carry = text;
    return { text: '', end };
  }

  private readTag(input: string, at: number, final: boolean): ReadStep | undefined {
    if (input[at] !== '<') return;
    const rest = input.slice(at);
    if (!final && (TAG.startsWith(rest) || (rest.length < CLOSE.length && CLOSE.startsWith(rest)))) {
      return this.defer(rest, input.length);
    }
    if (rest.startsWith(TAG) && (rest.length === TAG.length || /[\s/>]/.test(rest[TAG.length]!))) {
      this.literal = this.depth === 0 && !!(this.fence || this.inline);
      this.depth++;
      return { end: at + TAG.length, text: '' };
    }
    if (rest.startsWith(CLOSE)) return { end: at + CLOSE.length, text: this.closeTag() };
    if (final && rest.startsWith('<oai-') && TAG.startsWith(rest)) return { end: input.length, text: '' };
  }

  private closeTag(): string {
    if (this.depth === 0) return this.fence || this.inline ? CLOSE : '';
    if (--this.depth !== 0) return '';
    const body = this.body;
    this.body = '';
    if (body === null) return '';
    // Preserve literal syntax examples, not arbitrary private content wrapped in a Markdown fence.
    if (this.literal && /^>\s*(?:example|…|\.\.\.)?\s*$/.test(body)) return TAG + body + CLOSE;
    this.count += countEntries(body);
    return '';
  }

  private readPrivate(input: string, at: number, final: boolean): ReadStep {
    const c = input[at]!;
    if (this.literal && this.body === '>' && (c === '`' || c === '~')) {
      this.depth = 0;
      this.body = '';
      const marker = this.readMarker(input, at, final);
      return { end: marker.end, text: TAG + '>' + marker.text };
    }
    return this.readBody(input, at);
  }

  private readMarkdown(input: string, at: number, final: boolean): ReadStep | undefined {
    return input[at] === '`' || input[at] === '~' ? this.readMarker(input, at, final) : undefined;
  }

  private readBody(input: string, at: number): ReadStep {
    const next = this.literal && this.body === '' && input[at] === '>' ? at + 1 : input.indexOf('<', at + 1);
    const end = next < 0 ? input.length : next;
    if (this.body !== null) this.body = this.body.length + end - at <= MAX_BODY ? this.body + input.slice(at, end) : null;
    return { end, text: '' };
  }

  private readMarker(input: string, at: number, final: boolean): ReadStep {
    const c = input[at]!;
    let end = at + 1;
    while (input[end] === c) end++;
    const run = input.slice(at, end);
    if (end === input.length && !final) return this.defer(run, end);
    if (this.lineStart && run.length >= 3 && !this.inline) {
      if (!this.fence) this.fence = run;
      else if (this.fence[0] === c && run.length >= this.fence.length) this.fence = '';
    } else if (!this.fence && c === '`') {
      if (!this.inline) this.inline = run;
      else if (this.inline === run) this.inline = '';
    }
    this.lineStart = false;
    return { end, text: run };
  }

  private noteProse(c: string) {
    if (c === '\n') { this.lineStart = true; this.indent = 0; this.inline = ''; }
    else if (this.lineStart && c === ' ') this.lineStart = ++this.indent <= 3;
    else this.lineStart = false;
  }

  finish(citation?: unknown) {
    const text = this.push('', true);
    return { text, count: codexMemoryEntryCount(citation) ?? this.count };
  }
}

export function codexReplyDisplay(text: string, citation?: unknown) {
  // The record tree and its decoder both read each line. Ordinary history needs no Markdown scan.
  if (!text.includes('<oai-') && !text.includes('</oai-')) return { text, count: codexMemoryEntryCount(citation) ?? 0 };
  const stream = new CodexReplyDisplay();
  const visible = stream.push(text);
  const end = stream.finish(citation);
  return { text: visible + end.text, count: end.count };
}

/** Only this whitelisted integer crosses ACP. No provider object crosses this boundary. */
export function memoryCountMeta(count: number) {
  return Number.isSafeInteger(count) && count > 0 ? { guguMemoryCitationCount: count } : undefined;
}


/** Per-thread app-server adapter. Completed items either close their own stream or (on replay)
 * carry the whole reply. Never append the native snapshot to already delivered deltas. */
export class CodexReplyUpdates {
  private readonly streams = new Map<string, CodexReplyDisplay>();

  private update(id: string, text: string, count = 0) {
    const meta = memoryCountMeta(count);
    return text || meta ? { sessionUpdate: 'agent_message_chunk' as const, messageId: id,
      content: { type: 'text' as const, text }, ...(meta ? { _meta: meta } : {}) } : null;
  }
  delta(id: string, text: string) {
    const stream = this.streams.get(id) ?? new CodexReplyDisplay();
    this.streams.set(id, stream);
    return this.update(id, stream.push(text));
  }
  complete(id: string, text: string, citation?: unknown) {
    const stream = this.streams.get(id);
    this.streams.delete(id);
    const end = stream ? stream.finish(citation) : codexReplyDisplay(text, citation);
    return this.update(id, end.text, end.count);
  }
  flush() {
    return [...this.streams.keys()].flatMap(id => this.complete(id, '') ?? []);
  }
}
