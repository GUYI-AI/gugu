import { sliceWholeCharacters } from '@gugu/core/shared/unicodeSlice';
import type { ActivityPreviewSource } from '@gugu/session-chat-ui/activity-preview';

export type SearchItemKind = 'project' | 'session';

export interface SearchItem {
  kind: SearchItemKind;
  id: string;
  projectId: string | null;
  title: string;
  subtitle: string;
  score: number;
  lastInteractedAt?: string | null;
}

/** A message said in a local task, as task search finds it (turn_text). */
export interface SessionTurnHit {
  sessionId: string;
  projectId: string;
  title: string;
  archived: boolean;
  itemId: string;
  role: 'user' | 'assistant';
  excerpt: string;
  activity?: ActivityPreviewSource | null;
  at: string;
}

/** The visible part of a matched text around the query's first piece, for a result row: `lead` characters before it. */
export function excerpt(text: string, query: string, lead = 30): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const first = query.trim().split(/\s+/)[0] ?? '';
  const at = matchRanges(flat, first)[0]?.start ?? 0;
  const start = Math.max(0, at - lead);
  const end = Math.min(flat.length, start + 120);
  return `${start > 0 ? '…' : ''}${sliceWholeCharacters(flat, start, end)}${end < flat.length ? '…' : ''}`;
}

/** Whitespace, punctuation and symbols: not part of a name's key. */
export const NAME_KEY_IGNORED = /[\s\p{P}\p{S}]+/gu

/** 字形簇:分解形(e + 重音、韩文字母)在簇内才合得回一个字,高亮也按簇切,不把代理对切成两半。 */
export const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** 逐簇折叠:NFKC(全角→半角、分解形合成)、先大写再小写(ς/σ 这类只差大小写的并成一种)、去掉空白/标点/符号。
 *  from[i] = 折叠后第 i 个字来自原文哪个簇(簇首下标)。查询与名字走同一套,两边才比得上:@ 选人、快速切换的排序,
 *  和本机搜索索引(search-service 存名字的键、把查询的每个词折成同样的键)。 */
export function foldNameKey(value: string): { key: string; from: number[] } {
  let key = '';
  const from: number[] = [];
  for (const { segment, index } of graphemes.segment(value)) {
    const folded = segment.normalize('NFKC').toUpperCase().toLowerCase().replace(NAME_KEY_IGNORED, '');
    key += folded;
    for (let k = 0; k < folded.length; k += 1) from.push(index);
  }
  return { key, from };
}

/** 比较用的键(见 foldNameKey)。 */
export function normalizeMentionKey(value: string): string {
  return foldNameKey(value).key;
}

export interface CommandPaletteQuery {
  query: string;
}

/** Task content search: the query and how many of the newest hits to return (the search panel counts them). */
export interface SessionTurnQuery {
  query: string;
  limit?: number;
}

export type SearchBackfillProgress = { state: 'running' | 'complete' | 'failed'; done: number; total: number };
export type SessionTurnIndexStatus = { state: 'preparing' | 'ready' | 'failed'; done?: number; total?: number };

/** Where each whitespace-separated piece of the query occurs in text (case-insensitive), merged, for highlighting. */
export function matchRanges(text: string, query: string): { start: number; end: number }[] {
  const lower = text.toLowerCase();
  const starts: number[] = [];
  const ends: number[] = [];
  let offset = 0;
  for (const char of text) {
    const folded = char.toLowerCase();
    for (let index = 0; index < folded.length; index += 1) { starts.push(offset); ends.push(offset + char.length); }
    offset += char.length;
  }
  const ranges: { start: number; end: number }[] = [];
  for (const piece of query.trim().toLowerCase().split(/\s+/).filter(Boolean)) {
    for (let at = lower.indexOf(piece); at !== -1; at = lower.indexOf(piece, at + piece.length)) ranges.push({ start: starts[at], end: ends[at + piece.length - 1] });
  }
  ranges.sort((a, b) => a.start - b.start);
  const merged: { start: number; end: number }[] = [];
  for (const range of ranges) {
    const last = merged.at(-1);
    if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
    else merged.push({ ...range });
  }
  return merged;
}

export interface WorkspaceFileSearchQuery {
  workspaceId: string;
  query: string;
  limit?: number;
}

export interface WorkspaceFileHit {
  path: string;
  filename: string;
}
