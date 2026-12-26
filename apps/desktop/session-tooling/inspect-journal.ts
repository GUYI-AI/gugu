/**
 * pnpm exec tsx apps/desktop/session-tooling/inspect-journal.ts SESSION --journal-dir DIR [--records ROOT] [--text]
 * DIR contains SESSION.v2.jsonl. Use a trusted local journal: its source lines name files to read.
 * --records supplies the native record root when the journal does not include a path. --text adds
 * message text to local output. Never print thinking, tool arguments, results or attachments.
 */
import { createReadStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { readClaudeRecord } from '@gugu/core/local/agent/transcriptSources/claudeCode';
import { readCodexRecord } from '@gugu/core/local/agent/transcriptSources/codex';
import type { TranscriptItem, TranscriptTurn } from '@gugu/session-core/acp';
import {
  journalV2Name, parseJournalLine, ReadBounds, resolveClaudeSessionFile, resolveRolloutFile, rolloutPrefixes,
  SessionRecordNotFoundError, type JournalTurnBody, type JournalV2Line, type SessionRecordHarness,
} from '@gugu/session-core/session-record';
import { placed } from '../electron/session/main/core/session-timeline/record-place';
import { openFold } from '../electron/session/main/core/session-timeline/fold';

type Reference = { id: string; name: string };
type Origin = { source?: number; line: string; refs: Reference[] };
type Source = Extract<JournalV2Line, { k: 'source' }>;
const quote = (text: string) => JSON.stringify(text);

function references(items: JournalTurnBody['items']): Reference[] {
  return items.flatMap((entry): Reference[] => {
    if ('o' in entry) return [];
    if (entry.s.kind === 'tool-group') return references(entry.s.children as unknown as JournalTurnBody['items']);
    return [{ id: entry.s.id, name: entry.t ? entry.r + '/' + entry.t : entry.r }];
  });
}

// Count physical lines (including blank and torn lines). The fold alone decides which turns survive.
async function scan(path: string, bounds: ReadBounds, visit: (raw: string, line: number) => void, end?: number) {
  const size = end ?? bounds.size(path, (await stat(path)).size);
  if (!size) return;
  const input = createReadStream(path, { end: size - 1 });
  const lines = createInterface({ input, crlfDelay: Infinity });
  let number = 0;
  try { for await (const raw of lines) visit(raw, ++number); }
  finally { lines.close(); input.destroy(); }
}

async function journalIndex(path: string, sessionId: string, bounds: ReadBounds) {
  const sources = new Map<number, Source>();
  const turns = new Map<string, Origin>();
  let base: string | undefined;
  const read = (file: string, mainIds?: ReadonlySet<string>) => scan(file, bounds, (raw, number) => {
    const row = parseJournalLine(raw);
    if (row?.k === 'head' && row.sessionId !== sessionId) throw new Error('Journal belongs to another session');
    if (row?.k === 'source') sources.set(row.seq, row);
    if (row?.k === 'base') base = join(dirname(file), basename(row.file));
    if (row?.k !== 'turn' || !Array.isArray(row.turn?.items)) return;
    const id = row.turn.referenceId === undefined ? row.key : row.turn.id;
    if (mainIds?.has(id)) return;
    turns.set(id, { source: row.src, line: basename(file) + ':' + number, refs: references(row.turn.items) });
  });
  await read(path);
  if (base) await read(base, new Set(turns.keys()));
  for (const turn of turns.values()) {
    if (turn.source !== undefined && !sources.has(turn.source)) {
      throw new Error(turn.line + ' refers to unknown record ' + turn.source);
    }
  }
  return { sources, turns };
}

// A line number is evidence for an id, never proof of resolution. The same message can span several lines.
function keys(harness: string, raw: string): string[] {
  const data = parseJournalLine<Record<string, unknown>>(raw);
  if (!data || typeof data !== 'object') return [];
  if (harness === 'codex') {
    const item = readCodexRecord(data).item;
    if (!item) return [];
    if (item.kind === 'tool_result') return ['tool:' + item.callId];
    if (!('id' in item) || !item.id) return [];
    if (item.kind === 'text' || item.kind === 'thinking') return ['message:' + item.id + '/' + item.kind];
    return [(item.kind === 'compaction' ? 'compaction:' : 'tool:') + item.id];
  }
  const record = readClaudeRecord(data);
  return record.items.flatMap((item) => {
    if (item.kind === 'tool_use') return ['tool:' + item.id];
    if (item.kind === 'tool_result') return ['tool:' + item.toolUseId];
    if (item.kind === 'compaction') return ['compaction:' + item.id];
    return record.messageId ? ['message:' + record.messageId + '/' + item.kind] : [];
  });
}

// Locate the exact same native tail and bounded parent history as the fold. A Codex receipt
// identifies a store, not necessarily the current segment. Never search a different store by id.
async function filesFor(source: Source, roots: string[]): Promise<Array<{ path: string; endByteOffset?: number }>> {
  if (source.harness !== 'codex' && source.harness !== 'claude') return [];
  const locator = placed({ harness: source.harness, roots }, source.providerSessionId, source.path);
  try {
    if (source.harness === 'claude') return [{ path: await resolveClaudeSessionFile(locator) }];
    const tail = await resolveRolloutFile(locator, false);
    return [...await rolloutPrefixes(locator, tail), { path: tail }];
  } catch (error) {
    if (error instanceof SessionRecordNotFoundError) return [];
    throw error;
  }
}

async function sourceLines(source: Source, roots: string[], bounds: ReadBounds) {
  const found = new Map<string, string[]>();
  for (const { path: file, endByteOffset } of await filesFor(source, roots)) {
    const name = basename(file);
    await scan(file, bounds, (raw, n) => {
      for (const key of new Set(keys(source.harness, raw))) {
        const hits = found.get(key) ?? [];
        hits.push(name + ':' + n);
        found.set(key, hits);
      }
    }, endByteOffset);
  }
  return found;
}

function* leaves(items: TranscriptItem[]): Generator<TranscriptItem> {
  for (const item of items) {
    if (item.kind === 'tool-group') yield* leaves(item.children as TranscriptItem[]);
    else yield item;
  }
}

function describe(turn: TranscriptTurn, origin: Origin | undefined, lines: Map<string, string[]> | undefined, text: boolean) {
  const items = [...leaves(turn.items)];
  const out = ['Turn ' + turn.seq + ' ' + quote(turn.id) + ' ' + (origin?.line ?? '(record only)')];
  for (const item of items) {
    if (item.kind === 'message') out.push('  ' + item.role + (text ? ' ' + quote(item.text) : ' (' + item.text.length + ' chars)'));
    else out.push('  ' + item.kind);
  }
  const ids = new Set(items.map(item => item.id));
  for (const ref of origin?.refs ?? []) {
    const missing = !ids.has(ref.id) || ids.has(ref.id + ':session-notice:transcript-entry-missing');
    const where = lines?.get(ref.name)?.join(', ') ?? 'no matching line';
    out.push('  ' + quote(ref.name) + ' ' + (missing ? 'missing' : 'resolved') + ' (' + where + ')');
  }
  return out.join('\n');
}

export async function inspectJournal(sessionId: string, dir: string, roots: string[], text: boolean, write: (line: string) => void) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(sessionId)) throw new Error('Invalid session id');
  const bounds = new ReadBounds();
  const { sources, turns } = await journalIndex(join(dir, journalV2Name(sessionId)), sessionId, bounds);
  const harness = sources.values().next().value?.harness;
  if (harness && !['codex', 'claude', 'pi', 'qwen', 'codebuddy', 'copilot', 'hermes', 'opencode'].includes(harness)) {
    throw new Error('Unsupported record harness');
  }
  if (Array.from(sources.values()).some(s => s.harness !== harness)) throw new Error('Mixed record harnesses');
  // Even a one-shot fold can spill turns. It must never open the application's checkpoint or turn store.
  const scratch = await mkdtemp(join(tmpdir(), 'inspect-journal-'));
  try {
    let failure: unknown;
    const { fold } = await openFold({
      sessionId, journalPrimary: true, locator: null, journal: { harness: 'gugu', providerSessionId: sessionId, roots: [dir] },
      ...(harness ? { place: { harness: harness as SessionRecordHarness, roots } } : {}),
      checkpoint: join(scratch, 'checkpoint'), turns: join(scratch, 'turns'),
    }, { live: false, readBounds: bounds, onError: error => { failure = error; }, warn: message => process.stderr.write(message + '\n') });
    try {
      if (failure) throw failure;
      const locations = new Map<number, Map<string, string[]>>();
      for (const source of sources.values()) locations.set(source.seq, await sourceLines(source, roots, bounds));
      for await (const page of fold.pages()) {
        if (failure) throw failure;
        for (const turn of page) {
          const origin = turns.get(turn.id);
          write(describe(turn, origin, locations.get(origin?.source ?? -1), text));
        }
      }
    } finally { await fold.dispose(); }
  } finally { await rm(scratch, { recursive: true, force: true }); }
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    'journal-dir': { type: 'string' }, records: { type: 'string', multiple: true }, text: { type: 'boolean' },
  } });
  if (positionals.length !== 1 || !values['journal-dir']) {
    throw new Error('Usage: inspect-journal SESSION --journal-dir DIR [--records ROOT] [--text]');
  }
  await inspectJournal(positionals[0], resolve(values['journal-dir']), (values.records ?? []).map(path => resolve(path)),
    values.text ?? false, line => process.stdout.write(line + '\n'));
}

if (require.main === module) void main().catch(error => {
  process.stderr.write(String(error) + '\n');
  process.exitCode = 1;
});
