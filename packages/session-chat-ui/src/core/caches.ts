/**
 * ChatCaches — per-ChatRoot instance data caches.
 *
 * Each mounted ChatRoot creates its own bundle via `createChatCaches()`.
 * The bundle owns Map-backed caches (blocks, syntax highlight tokens, diff
 * rows, mermaid SVG) so different instances never share mutable state and
 * teardown is a single `caches.clear()` call.
 *
 * Distribution of global vs instance-scoped state
 * ─────────────────────────────────────────────────
 * Stays global (intentional):
 *   _highlighter (Shiki engine)  — stateless, expensive one-time init.
 *   nodeMemo / blockMemo         — WeakMap keyed by object identity, GC'd.
 *   pretext internal caches      — third-party global; flushed via clearTextMeasure().
 *   SUPPORTED_LANGS etc.         — immutable constants.
 *
 * Moved to per-instance (this file):
 *   blockCache       — string-keyed by messageId; kept in the order rows were last on screen, PARSE_CACHE_CHARS of markdown across all conversations.
 *   highlightCache   — content-keyed; bounded LRU 200, but leaked across instances.
 *   diffCache        — content-keyed; bounded LRU 100, but leaked across instances.
 *
 * ── Reaching the bundle ──────────────────────────────────────────────────────
 * Two execution contexts need caches:
 *   Measure path  — has MeasureCtx → add ctx.caches.
 *   Render leaves — Solid components deep in Project → add CachesContext + useCaches().
 */

import { clearCache as clearPretextInternalCaches } from '@chenglou/pretext';
import { clearHtmlMeasure } from '@session-chat/components/rows/markdown/html/layout';
import { clearMathMeasure } from '@session-chat/components/rows/markdown/math/layout';
import type { SessionPatch } from '@gugu/session-core/acp';
import { parsePatchRows } from '@session-chat/components/rows/tools/diff/diff-lines';
import type { DiffRow } from '@session-chat/components/rows/tools/diff/diff-lines';
import { renderMermaidDiagram } from '@session-chat/core/mermaid/render';
import { createSignal } from 'solid-js';
import {
  createDefaultHighlighter,
  type ChatHighlighter,
  type HighlightResult,
} from './highlight/highlighter';
import type { Block } from './markdown/document';
import { blocksPlainText } from './markdown/plain-text';
import type { FileLinkReadings } from './markdown/to-html';
import type { MentionProvider } from './markdown/mention-provider';
import { disclosureDepthChange } from '@gugu/session-shared/markdown/dialect';
import { parseMarkdownToBlocks } from './markdown/parse';

// ── Streaming parse helpers ───────────────────────────────────────────────────
//
// Incremental (append-aware) streaming parser state. During streaming each new
// chunk re-parses only the "growing" tail (text after the last safe boundary).
// Outside a disclosure, safe boundaries are:
//   • A closing code fence line (3+ backticks/tildes at line start) — the code
//     block is structurally complete at this point and can be committed without
//     waiting for a trailing blank line.
//   • A blank line that is not inside an open code fence.
//
// The settled prefix keeps its Block object identities across chunks so
// blockMemo (WeakMap-keyed by Block ref) hits for them — turning the O(n²)
// re-parse/re-measure/re-render into O(tail) per chunk.

type ParsedPrefix = { text: string; blocks: Block[] };
type Revision = ParsedPrefix & { paragraphEnd?: number };
type StreamingRecord = {
  stable: ParsedPrefix & { disclosures: number };
  /** Measurement, paint, find and the accessible label all read the same revision. */
  last?: Revision;
};

// @@@streaming-hard-breaks - A long paragraph can reuse its parsed lines, but a hard break never
// settles a block. Only plain lines can extend it without changing the preceding Markdown.
const LINES_PER_GROUP = 64;
const plainLine = /^[\p{L}\p{N}]+(?: +[\p{L}\p{N}]+)*$/u;

function extendParagraph(last: Revision, markdown: string): Revision | undefined {
  if (last.paragraphEnd === undefined || !markdown.startsWith(last.text)) return;
  const block = last.blocks.at(-1);
  if (block?.kind !== 'html') return;
  const start = block.paragraph?.start ?? block;
  const lines = markdown.slice(last.paragraphEnd).split(/\r?\n/);
  if (lines.shift() !== '') return;
  if (lines.at(-1) === '') lines.pop();
  if (!lines.every(line => plainLine.test(line))) return;
  // Only letters, numbers and spaces pass plainLine. Each newline is the dialect's inline break.
  if (!lines.length) return { ...last, text: markdown };
  const groups: string[] = [];
  for (let i = 0; i < lines.length; i += LINES_PER_GROUP) {
    groups.push(lines.slice(i, i + LINES_PER_GROUP).join('<br>\n'));
  }
  const inline = '<br>\n' + groups.join('<br>\n');
  const text = start.text + '\n' + lines.join('\n');
  const html = start.html.slice(0, -'</p>'.length) + inline + '</p>';
  const blocks = [...last.blocks.slice(0, -1), { ...start, paragraph: { start, inline, groups }, text, html }];
  return { text: markdown, blocks, paragraphEnd: last.paragraphEnd };
}

const FENCE = /^(?:[ \t]|>|(?:[-*+]|\d+[.)])[ \t])*(?:`{3,}|~{3,})/;

/** Whether the text ends inside a code fence: what follows is code, to be painted as written. */
function endsInFence(text: string): boolean {
  return text.split('\n').filter((line) => FENCE.test(line)).length % 2 === 1;
}

/** The backtick run a line leaves open: where it starts and how long it is. A longer or shorter run inside is code. */
function openCode(line: string): { at: number; run: string } | null {
  let open: { at: number; run: string } | null = null;
  for (const match of line.matchAll(/\\[\s\S]|`+/g)) {
    if (match[0][0] === '\\' && !open) continue;
    const run = match[0].replace(/^\\/, '');
    if (run[0] !== '`') continue;
    if (!open) open = { at: match.index, run };
    else if (open.run === run) open = null;
  }
  return open;
}

/**
 * A link or a code span still being written, drawn as what it is about to be: its address or its backtick would show
 * as text, wrap onto lines of its own, and give them back when it closes. An open fence is code already.
 */
function finishInline(text: string): string {
  const lines = text.split('\n');
  if (endsInFence(text)) {
    // The closing fence arrives one mark at a time.
    if (/^[ \t]*(?:`{1,2}|~{1,2})$/.test(lines.at(-1)!)) lines.pop();
    return lines.join('\n');
  }
  let line = lines.pop()!;
  if (!FENCE.test(line)) {
    const code = openCode(line);
    if (code) {
      // Nothing in it yet, or its closing run half written: neither is drawn.
      const inside = line.slice(code.at + code.run.length).replace(/`+$/, '');
      line = inside.trim() ? `${line.slice(0, code.at + code.run.length)}${inside}${/`/.test(inside.slice(-1)) ? ' ' : ''}${code.run}` : line.slice(0, code.at);
    } else {
      line = line.replace(/!\[[^\]]*(?:\](?:\([^)]*)?)?$/, '').replace(/!$/, '').replace(/\[(?!\^)([^[\]]*)(?:\]|\]\([^)]*)?$/, '$1');
    }
  }
  // One or two `-` or `=` under a line of text would make that line a heading until the list item they start is written.
  if (lines.at(-1)?.trim() && /^[ \t>]*(?:-{1,2}|={1,2})[ \t]*$/.test(line)) return lines.join('\n');
  return [...lines, line].join('\n');
}

/** The growing end of a streamed reply, drawn as what it is about to be. `asWritten`: painted exactly as received. */
function parseGrowing(growing: string, parse: (text: string) => readonly Block[]): { parsed: readonly Block[]; asWritten: boolean } {
  // A table is a table from its second line on: until that line is whole, its first would show as raw pipes.
  const opening = /(?:^|\n)(\|[^\n]*(?:\n[|:\- ]*)?)$/.exec(growing);
  const table = opening && !/(?:^|\n)\|[^\n]*$/.test(growing.slice(0, opening.index)) && !growing.split('\n').some((line) => FENCE.test(line));
  const drawn = finishInline(growing);
  // Lines may be added to the painted paragraph only when it is painted as written.
  let asWritten = !table && drawn === growing;
  let parsed = parse(table ? growing.slice(0, -opening[1].length) : drawn);
  // An unfinished `**` is drawn as the bold it is about to be. Held back, it took its whole block with it: a list
  // vanished and came back at every item that opens in bold, and the page jumped by its height.
  // Never inside an open fence: the `*` closing `SELECT *` there is code, not the start of a bold.
  if (!table && !endsInFence(drawn) && (hasUnclosedStrongMarker(parsed) || /(?:^|\s)\*{1,2}$/.test(drawn))) {
    asWritten = false;
    const bare = finishInline(drawn.replace(/\*+$/, '').trimEnd()).trimEnd();
    parsed = parse(bare);
    // `src/**/*.ts` opens nothing: closing it would turn a path into bold until the next word.
    if (hasUnclosedStrongMarker(parsed) && !/(?:\/\*\*|\*\*\/)[^*]*$/.test(bare)) parsed = parse(`${bare}**`);
  }
  return { parsed, asWritten };
}

/** A parsed streaming tail still waiting for a closing `**` (see HtmlBlock.pendingStrong). */
function hasUnclosedStrongMarker(blocks: readonly Block[]): boolean {
  return blocks.some((block) => block.kind === 'html' && block.pendingStrong === true);
}

/**
 * Returns the position in `tail` immediately after the last safe streaming
 * parse boundary. Outside a disclosure two events constitute a safe boundary:
 *
 *   1. A closing code fence line (3+ backticks/tildes at line start that
 *      transitions `inside` from true to false). The code block is
 *      structurally complete at this point — remark parses it identically
 *      in isolation — so we commit immediately without waiting for a trailing
 *      blank line.
 *   2. A blank line (`\n\n`) that is not inside an open code fence.
 *
 * Returns 0 when no safe boundary exists (the entire tail is still growing).
 *
 * The stable prefix only ever ends at such a boundary, so `tail` never starts
 * inside a fence.
 */
function findSafeStreamBoundary(tail: string): number {
  let inside = false;
  let lastSafe = 0;
  let details = 0;
  let i = 0;

  while (i < tail.length) {
    const nlIdx = tail.indexOf('\n', i);
    if (nlIdx === -1) break;
    const line = tail.slice(i, nlIdx);
    const isFence = /^\s*(`{3,}|~{3,})/.test(line);
    // A blank line or a code example inside a disclosure cannot settle its opening tag.
    if (!inside && line.includes('details>')) details = Math.max(0, details + disclosureDepthChange(line));
    if (isFence) {
      inside = !inside;
      // A line that just closed a fence is a safe commit point: the fenced
      // code block is structurally complete even without a trailing blank line.
      if (!inside && !details) lastSafe = nlIdx + 1;
    }
    // A blank line outside a fence is also a safe boundary.
    if (!inside && !details && tail[nlIdx + 1] === '\n') {
      lastSafe = nlIdx + 2;
    }
    i = nlIdx + 1;
  }

  return lastSafe;
}

// ── Cache key helpers ─────────────────────────────────────────────────────────

// ── LRU helpers ───────────────────────────────────────────────────────────────

function lruGet<V>(cache: Map<string, V>, key: string): V | undefined {
  const val = cache.get(key);
  if (val !== undefined) {
    cache.delete(key);
    cache.set(key, val);
  }
  return val;
}

function lruSet<V>(cache: Map<string, V>, key: string, val: V, maxSize: number): void {
  if (cache.size >= maxSize) {
    cache.delete(cache.keys().next().value!);
  }
  cache.set(key, val);
}

// ── SharedCaches ─────────────────────────────────────────────────────────────
//
// Content-addressed caches that are safe to share across all conversations.
// Owned by ChatContext; survives view mounts/unmounts.

export type SharedCaches = {
  /**
   * Syntax-highlight code; returns null for unsupported languages.
   * Caches result in a bounded LRU (200 entries).
   */
  highlight(code: string, lang: string | undefined): HighlightResult | null;
  /**
   * Like `highlight`, but first waits for the language's grammar if the
   * highlighter loads it lazily. Resolves null for unsupported languages, or
   * when the grammar failed to load (logged).
   */
  highlightWhenReady(code: string, lang: string | undefined): Promise<HighlightResult | null>;
  /**
   * Cache-only highlight lookup; never triggers parsing.
   * Use for the synchronous fast-path on scroll-back re-mounts.
   */
  peekHighlight(code: string, lang: string | undefined): HighlightResult | null;
  /** Compute a line-level diff with bounded LRU caching (100 entries). */
  computeDiff(patch: SessionPatch): DiffRow[];
  /**
   * Render a Mermaid diagram source to an SVG string (one for every theme).
   * Resolves null when pele rejects the source, or when `signal` aborted it first.
   * Caches result in a bounded LRU (100 entries).
   */
  renderMermaid(source: string, signal?: AbortSignal): Promise<string | null>;
  /**
   * Cache-only Mermaid SVG lookup; never triggers rendering.
   * Use for the synchronous fast-path on scroll-back re-mounts.
   */
  peekMermaid(source: string): string | null;
  /**
   * Flush pretext's internal global caches.
   * Call after fonts load (glyph metrics change with the loaded font).
   * Width changes do NOT require this flush — the block fingerprint
   * (measureEpoch|width|collapsed) already handles width invalidation.
   */
  clearTextMeasure(): void;
  /**
   * The height an ```html-render page last reported, by source; undefined before it has run once. A reactive read:
   * a row measuring the page re-measures when its page reports (bounded LRU, 200 entries).
   */
  htmlRenderHeight(source: string, width: number): number | undefined;
  setHtmlRenderHeight(source: string, width: number, height: number): void;
};

// ── ParseCaches ───────────────────────────────────────────────────────────────
//
// messageId-keyed parse caches. Owned by ChatState (per conversation); ties
// Block object identities to a specific message so WeakMap measurement caches
// hit across streaming updates.

export type ParseCaches = {
  /** Per-segment native scroll intent; survives virtual-row unmounts and view remounts. */
  processScrollPositions: Map<string, { top: number; atEnd: boolean }>;

  /**
   * Parse markdown into a Block[] with identity-stable caching per messageId. Every conversation's parses together keep
   * up to `PARSE_CACHE_CHARS` of markdown; past it, the rows off screen the longest are dropped and parse again when they return.
   */
  parseBlocks(id: string, markdown: string): Block[];
  /** The kept blocks when they are current, else a parse that is not kept: for reading every row (find). */
  readBlocks(id: string, markdown: string): Block[];
  /** The name of a chat file, once the host has read it for a row that shows it (`onFileLinksShown`). */
  fileName(href: string): string | undefined;
  /**
   * Rows' reader text for one find: read every row without keeping its blocks, and keep only its text, in the same
   * budget as the blocks (never on screen, so it goes with the rows off screen the longest). What one find reads does
   * not push out what it read before: the budget is trimmed once, at `done`. A conversation larger than the budget then
   * parses again on the next query only the part that did not fit, instead of every row.
   */
  readerTexts(): { text(id: string, markdown: string): string; done(): void };
  /** The rows on screen now (their item ids; none when the view leaves): the most recently seen, never dropped while they are on screen. */
  seeRows(onScreen: ReadonlySet<string>): void;
  /**
   * Incremental streaming parse. Reads of the same revision share the result.
   *
   * Maintains a per-id streaming record that tracks the stable prefix (text
   * whose Block objects are reused across chunks so blockMemo hits for them).
   * Only the growing tail after the last safe boundary is re-parsed on each
   * chunk. Safe boundaries are:
   *   • A closing code fence line (commits the code block immediately).
   *   • A blank line outside any open code fence.
   *
   * Inside a long paragraph, a run of plain lines also reuses the preceding lines
   * until new syntax can affect their meaning.
   *
   * Call this while `item.streaming === true`; switch to the normal
   * `parseBlocks` after the turn is frozen — that final call clears the record.
   *
   * Limitations (acceptable for chat use):
   *   - Non-append mutations (edit/replay) fall back to a full reparse.
   *   - Link-reference definitions and exotic loose-list continuations near
   *     a blank-line boundary may not parse identically in isolation vs. in
   *     context.
   */
  parseBlocksStreaming(id: string, markdown: string): Block[];
  /** A withdrawn row never reaches the committed parser that releases its streaming record. */
  retainStreams(ids: ReadonlySet<string>): void;
  /** Drop all parse caches. Call when the ChatState disposes or its transcript is released. */
  clearAll(): void;
};

// ── ChatCaches ────────────────────────────────────────────────────────────────
//
// Full bundle provided to CachesContext and MeasureCtx. Assembled by ChatView
// from SharedCaches (context) + ParseCaches (state). Leaf components call
// useCaches() to obtain this.

export type ChatCaches = SharedCaches & ParseCaches;

const HIGHLIGHT_CACHE_MAX = 200;
const DIFF_CACHE_MAX = 100;
const MERMAID_CACHE_MAX = 100;
const HTML_RENDER_HEIGHTS_MAX = 200;

// ── createSharedCaches ────────────────────────────────────────────────────────
//
// Creates the content-addressed caches owned by ChatContext. Safe to share
// across all conversations; survives view mounts/unmounts.

export function createSharedCaches(highlighter?: ChatHighlighter): SharedCaches {
  const hl = highlighter ?? createDefaultHighlighter();

  // Syntax highlight LRU — keyed by `${resolvedLang}\x00${code}`.
  const highlightCache = new Map<string, HighlightResult>();

  // Patch-row LRU — keyed by the complete canonical block, including scope and metadata.
  const diffCache = new Map<string, DiffRow[]>();

  // Mermaid SVG LRU — keyed by source.
  const mermaidCache = new Map<string, string>();

  // A page wraps at the reader's width. Its measurements are reusable only at that width.
  const htmlRenderHeights = new Map<string, number>();
  const [htmlRenderReports, setHtmlRenderReports] = createSignal(0);

  function highlight(code: string, lang: string | undefined): HighlightResult | null {
    const key = `${lang ?? ''}\x00${code}`;
    const cached = lruGet(highlightCache, key);
    if (cached) return cached;
    try {
      const result = hl.highlight(code, lang);
      if (!result) return null;
      lruSet(highlightCache, key, result, HIGHLIGHT_CACHE_MAX);
      return result;
    } catch {
      return null;
    }
  }

  return {
    highlight,

    async highlightWhenReady(code, lang) {
      const pending = hl.load?.(lang);
      if (pending) {
        try {
          await pending;
        } catch (error) {
          console.error(`[chat-ui] failed to load syntax grammar for "${lang}"`, error);
          return null;
        }
      }
      return highlight(code, lang);
    },

    peekHighlight(code, lang) {
      return lruGet(highlightCache, `${lang ?? ''}\x00${code}`) ?? null;
    },

    computeDiff(patch) {
      const key = JSON.stringify(patch);
      const cached = lruGet(diffCache, key);
      if (cached) return cached;
      const result = parsePatchRows(patch);
      lruSet(diffCache, key, result, DIFF_CACHE_MAX);
      return result;
    },

    async renderMermaid(source, signal) {
      const hit = lruGet(mermaidCache, source);
      if (hit !== undefined) return hit;
      try {
        const svg = await renderMermaidDiagram(source, signal);
        lruSet(mermaidCache, source, svg, MERMAID_CACHE_MAX);
        return svg;
      } catch {
        return null;
      }
    },

    peekMermaid(source) {
      return mermaidCache.get(source) ?? null;
    },

    clearTextMeasure() {
      // Flush pretext's internal glyph cache (metrics change when fonts load).
      // Width changes do NOT require this flush — block fingerprints
      // (measureEpoch|width|collapsed) handle width invalidation.
      clearPretextInternalCaches();
      // Every html block box was laid out against the faces resolved at the time.
      clearHtmlMeasure();
      // Same reason, different typesetter: every cached formula box was laid
      // out against whichever faces were resolved at the time, and the KaTeX
      // faces are among the ones that arrive late.
      clearMathMeasure();
    },

    htmlRenderHeight(source, width) {
      htmlRenderReports();
      return htmlRenderHeights.get(`${Math.round(width)}\x00${source}`);
    },

    setHtmlRenderHeight(source, width, height) {
      const key = `${width}\x00${source}`;
      if (htmlRenderHeights.get(key) === height) return;
      lruSet(htmlRenderHeights, key, height, HTML_RENDER_HEIGHTS_MAX);
      setHtmlRenderReports((n) => n + 1);
    },
  };
}

// ── createParseCaches ─────────────────────────────────────────────────────────
//
// Creates the messageId-keyed parse caches owned by ChatState (per conversation).
// Keeping Block object identities stable across streaming updates is what lets
// WeakMap measurement caches hit without full re-measurement.

/**
 * Markdown the parse caches of every conversation keep together (in characters): rows' parsed blocks, and the reader
 * text find read from rows (counted at its markdown, though it is smaller). A row's parse holds its html and its
 * reader text, measured at about four bytes per character of markdown: about 16 MB in all, however many conversations
 * hold their transcript and however long they are; some 130 long agent replies (~30k characters each) scroll back and
 * forth without parsing again.
 */
export const PARSE_CACHE_CHARS = 4 * 1024 * 1024;
/**
 * What a key adds to its row's item id: one delivered message of a batch (`DeliveryCard`), or a part with blocks of its
 * own (plan, its entries, its body). A part may sit on a part (`<id>:batch-1:plan`): all of them come off.
 */
const ROW_PART = /(?::(?:batch-\d+|plan|body|e\d+))+$/;

/** A conversation's kept parses: its rows' blocks, the reader text find read from its rows, and its rows on screen. */
type Kept = { blocks: Map<string, KeptParse>; texts: Map<string, KeptText>; onScreen: ReadonlySet<string> };
type KeptParse = { kind: 'blocks'; text: string; files: string; blocks: Block[]; key: string; cache: Kept };
type KeptText = { kind: 'text'; markdown: string; text: string; key: string; cache: Kept };
/**
 * Every conversation's kept parses in one queue, in the order they were last on screen or read, the oldest first.
 * `reads`: the reader text of each find under way, which no trim drops until that find ends.
 */
export type ParseBudget = { kept: Set<KeptParse | KeptText>; chars: number; reads: Set<Set<KeptText>> };
const sharedBudget: ParseBudget = { kept: new Set(), chars: 0, reads: new Set() };

/** What a kept parse costs the budget: the markdown it was read from, in characters. */
const charsOf = (kept: KeptParse | KeptText) => kept.kind === 'blocks' ? kept.text.length : kept.markdown.length;

function forgetKept(budget: ParseBudget, kept: KeptParse | KeptText): void {
  budget.kept.delete(kept);
  if (kept.kind === 'blocks') kept.cache.blocks.delete(kept.key);
  else kept.cache.texts.delete(kept.key);
  budget.chars -= charsOf(kept);
}

function keepIn(budget: ParseBudget, kept: KeptParse | KeptText): void {
  budget.kept.add(kept);
  budget.chars += charsOf(kept);
}

/**
 * Past the cap the oldest go, of whichever conversation, except the blocks of rows on screen now and the text a find
 * under way has read, which may hold more by themselves.
 */
function trimBudget(budget: ParseBudget): void {
  for (const kept of budget.kept) {
    if (budget.chars <= PARSE_CACHE_CHARS) return;
    if (kept.kind === 'blocks' ? kept.cache.onScreen.has(kept.key.replace(ROW_PART, '')) : budget.reads.size > 0 && [...budget.reads].some((read) => read.has(kept))) continue;
    forgetKept(budget, kept);
  }
}

/** What the host read of the files a parse's pills link (`HtmlBlock.fileLinks`), as one key. */
function readingsKey(blocks: readonly Block[], files: FileLinkReadings | undefined): string {
  const links = blocks.flatMap((block) => block.kind === 'html' ? block.fileLinks ?? [] : []);
  if (!files || !links.length) return '';
  return [files.unreadable, ...links.map((href) => {
    const read = files.readings.get(href);
    return read ? `${read.name ?? ''}\u0000${read.reason ?? ''}` : '';
  })].join('\u0001');
}

export function createParseCaches(
  mentionProvider?: MentionProvider,
  uri?: string,
  /** What the host read of the chat files messages link (`ChatSessionState.setFileReading`); read reactively. */
  fileLinks?: () => FileLinkReadings,
  /** Shared by every conversation; a test gives its own. */
  budget: ParseBudget = sharedBudget
): ParseCaches {
  // Block parse cache — keyed by messageId and the readings of the files its text links; how long a parse stays is
  // the budget's queue, shared with every other conversation.
  const cache: Kept = { blocks: new Map(), texts: new Map(), onScreen: new Set() };
  const blockCache = cache.blocks;
  const seen = (kept: KeptParse | KeptText) => {
    budget.kept.delete(kept);
    budget.kept.add(kept);
  };
  const current = (id: string, markdown: string, files: FileLinkReadings | undefined) => {
    const hit = blockCache.get(id);
    return hit && hit.text === markdown && hit.files === readingsKey(hit.blocks, files) ? hit : undefined;
  };

  // Streaming records live only while their message belongs to the active turn.
  const streamCache = new Map<string, StreamingRecord>();
  const processScrollPositions = new Map<string, { top: number; atEnd: boolean }>();
  const readBlocks = (id: string, markdown: string) => {
    const files = markdown.includes('gugu-file://') ? fileLinks?.() : undefined;
    return current(id, markdown, files)?.blocks ?? parseMarkdownToBlocks(id, markdown, mentionProvider, 0, uri, files);
  };

  return {
    processScrollPositions,
    parseBlocks(id, markdown) {
      // Clear any streaming record — this path is taken after turn freeze.
      streamCache.delete(id);
      // A text linking chat files is built with what the host read of them: a new reading of one of them builds it again.
      const files = markdown.includes('gugu-file://') ? fileLinks?.() : undefined;
      const hit = current(id, markdown, files);
      if (hit) {
        seen(hit);
        return hit.blocks;
      }
      const old = blockCache.get(id);
      if (old) forgetKept(budget, old);
      const blocks = parseMarkdownToBlocks(id, markdown, mentionProvider, 0, uri, files);
      const parse: KeptParse = { kind: 'blocks', text: markdown, files: readingsKey(blocks, files), blocks, key: id, cache };
      blockCache.set(id, parse);
      keepIn(budget, parse);
      trimBudget(budget);
      return blocks;
    },

    readBlocks,

    fileName: (href) => fileLinks?.().readings.get(href)?.name ?? undefined,

    readerTexts() {
      const read = new Set<KeptText>();
      budget.reads.add(read);
      return {
        text(id, markdown) {
          const kept = cache.texts.get(id);
          if (kept?.markdown === markdown) {
            seen(kept);
            read.add(kept);
            return kept.text;
          }
          if (kept) forgetKept(budget, kept);
          const text: KeptText = { kind: 'text', markdown, text: blocksPlainText(readBlocks(id, markdown)), key: id, cache };
          cache.texts.set(id, text);
          keepIn(budget, text);
          read.add(text);
          return text.text;
        },
        done() {
          budget.reads.delete(read);
          trimBudget(budget);
        },
      };
    },

    seeRows(rows) {
      cache.onScreen = rows;
      for (const parse of blockCache.values()) if (rows.has(parse.key.replace(ROW_PART, ''))) seen(parse);
      trimBudget(budget);
    },

    retainStreams(ids) {
      for (const id of streamCache.keys()) if (!ids.has(id)) streamCache.delete(id);
    },

    parseBlocksStreaming(id, markdown) {
      if (!markdown.trim()) {
        streamCache.delete(id);
        return [];
      }

      let rec = streamCache.get(id);
      if (rec?.last?.text === markdown) return rec.last.blocks;
      if (!rec || !markdown.startsWith(rec.stable.text)) {
        rec = { stable: { text: '', blocks: [], disclosures: 0 } };
        streamCache.set(id, rec);
      }

      const continued = rec.last && extendParagraph(rec.last, markdown);
      if (continued) {
        rec.last = continued;
        return continued.blocks;
      }

      const prefix = rec.stable;
      const tail = markdown.slice(prefix.text.length);
      const boundary = findSafeStreamBoundary(tail);
      const parse = (text: string) => parseMarkdownToBlocks(id, text, mentionProvider, prefix.blocks.length, uri, undefined, prefix.disclosures);
      if (boundary > 0) {
        const settled = tail.slice(0, boundary);
        const added = parse(settled);
        for (const block of added) if (block.kind === 'html') prefix.disclosures += block.disclosures?.length ?? 0;
        prefix.blocks = [...prefix.blocks, ...added];
        prefix.text += settled;
      }

      const growing = tail.slice(boundary);
      const { parsed, asWritten } = parseGrowing(growing, parse);
      const blocks = [...prefix.blocks, ...parsed];
      rec.last = { text: markdown, blocks };
      const last = parsed.at(-1);
      if (asWritten && last?.kind === 'html' && last.html.endsWith('</p>')) {
        const content = growing.replace(/\r?\n$/, '');
        const lines = content.split(/\r?\n/);
        if (lines.length >= LINES_PER_GROUP && plainLine.test(lines.at(-1)!)) {
          rec.last.paragraphEnd = prefix.text.length + content.length;
        }
      }
      return blocks;
    },

    clearAll() {
      for (const kept of [...blockCache.values(), ...cache.texts.values()]) forgetKept(budget, kept);
      cache.onScreen = new Set();
      streamCache.clear();
      processScrollPositions.clear();
    },
  };
}

// ── createChatCaches ──────────────────────────────────────────────────────────
//
// Legacy combined factory — used by the fallback CachesContext and direct
// story/test mounts that do not set up a full ChatContext + ChatState.
// Assembles SharedCaches + ParseCaches into a single ChatCaches bundle.

export function createChatCaches(
  highlighter?: ChatHighlighter,
  mentionProvider?: MentionProvider
): ChatCaches {
  const shared = createSharedCaches(highlighter);
  const parse = createParseCaches(mentionProvider);
  return { ...shared, ...parse };
}
