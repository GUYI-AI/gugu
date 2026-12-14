/**
 * Render-verify, stage 1 (node): fold native records through the product timeline (createSessionTimeline) into the
 * snapshots the session page would receive: one timeline tailing the record as it is written (foldLive), plus the
 * whole record read cold (foldCold), and write them for the browser stage
 * (src/tests/render-verify/render-verify.contract.test.tsx) to replay frame by frame.
 *
 * Inputs: every Claude / Codex fixture under session-core's __fixtures__ (blind run) and the hand-cut records in
 * src/tests/render-verify/records/ (one per reported defect). Output: src/tests/render-verify/.folded/<name>.json.
 *
 * Each prefix also carries `expected`: what the person typed, counted from the raw lines without the product's
 * reader (rawTyped below). An expectation taken from the folded turns would share any mistake the reader makes —
 * words it drops or glues to something else would vanish from the expectation too.
 */
import { appendFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { it } from 'vitest';
import { createSessionTimeline } from '../../src/session-record/timeline';
import { createClaudeJsonlSource } from '../../src/session-record/sources/claude-jsonl';
import { createCodexJsonlSource } from '../../src/session-record/sources/codex-jsonl';
import type { SessionRecordSource } from '../../src/session-record/contract';

const FIXTURES = fileURLToPath(new URL('../../src/session-record/__fixtures__/', import.meta.url));
const RECORDS = fileURLToPath(new URL('../../../session-chat-ui/src/tests/render-verify/records/', import.meta.url));
/** Real session records cut on a test machine: never committed (gitignored), deleted after the run. */
const REAL = fileURLToPath(new URL('../../../session-chat-ui/src/tests/render-verify/records-real/', import.meta.url));
const OUT = fileURLToPath(new URL('../../../session-chat-ui/src/tests/render-verify/.folded/', import.meta.url));
const SESSION = 'f1b2c3d4-0000-4000-8000-000000000001';
const THREAD = '019ed98a-a0ce-7f63-a9aa-04e0760a80c2';
/** At most this many prefixes per record: long fixtures are sampled evenly, the last prefix always kept. */
const MAX_STEPS = 48;

type Harness = 'claude' | 'codex';

/** Where a harness keeps a record under a root, and its source over that root (`live`: tailed as it grows). */
async function stage(harness: Harness, root: string, content: string, live: boolean): Promise<{ file: string; source: SessionRecordSource }> {
  const options = live ? { tailDriver: 'external' as const } : { readMode: 'snapshot' as const };
  if (harness === 'claude') {
    await mkdir(join(root, '-work-repo'), { recursive: true });
    const file = join(root, '-work-repo', `${SESSION}.jsonl`);
    await writeFile(file, content);
    return { file, source: createClaudeJsonlSource({ harness: 'claude', providerSessionId: SESSION, roots: [root] }, options) };
  }
  const day = join(root, '2026', '06', '18');
  await mkdir(day, { recursive: true });
  const file = join(day, `rollout-2026-06-18T07-03-21-${THREAD}.jsonl`);
  await writeFile(file, content);
  return { file, source: createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD, roots: [root] }, options) };
}

const timelineOptions = (harness: Harness) => ({ sessionId: `rv-${harness}`, now: () => Date.parse('2026-12-05T00:00:00Z') });

/** The whole record read cold, as a page opened later reads it. */
async function foldCold(harness: Harness, lines: string[]): Promise<unknown[]> {
  const root = await mkdtemp(join(tmpdir(), `render-verify-${harness}-`));
  try {
    const { source } = await stage(harness, root, lines.join('\n') + '\n', false);
    const timeline = await createSessionTimeline(source, timelineOptions(harness));
    try { return [...(await timeline.getSnapshot({ limit: 200 })).turns]; } finally { timeline.dispose(); }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/**
 * The record as the product's timeline sees it while it is written: one timeline tails the file, lines are appended
 * prefix by prefix and read with `catchUp`. A turn the timeline did not change stays the same object, and the host
 * compares turns by reference (transcript-sync `planHistorySync`): each snapshot is written as keys into one turn
 * table, so the browser stage rebuilds the same sharing.
 */
async function foldLive(harness: Harness, lines: string[], counts: number[]): Promise<{ table: Record<string, unknown>; keys: string[][] }> {
  const root = await mkdtemp(join(tmpdir(), `render-verify-${harness}-`));
  try {
    const { file, source } = await stage(harness, root, '', true);
    const timeline = await createSessionTimeline(source, timelineOptions(harness));
    const ids = new WeakMap<object, string>();
    const table: Record<string, unknown> = {};
    const keys: string[][] = [];
    try {
      let written = 0;
      for (const count of counts) {
        await appendFile(file, lines.slice(written, count).map((line) => line + '\n').join(''));
        written = count;
        await timeline.catchUp();
        keys.push((await timeline.getSnapshot({ limit: 200 })).turns.map((turn) => {
          let key = ids.get(turn);
          if (!key) { key = `t${Object.keys(table).length}`; ids.set(turn, key); table[key] = turn; }
          return key;
        }));
      }
      return { table, keys };
    } finally { timeline.dispose(); }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** Protocol blocks a harness or Gugu wraps around input (`<gugu_delivery>…</gugu_delivery>`, `<environment_context>`…). */
const WRAPPED = /<([a-z_][a-z0-9_-]*)\b[^>]*>[\s\S]*?<\/\1>/gi;
const NOT_TYPED = /^(?:<command-|<local-command|\(The conversation was stepped back)/;

/** The words of one input once protocol blocks are cut out; empty when nothing a person typed is left. */
function typedWords(text: string): string {
  const words = text.replace(WRAPPED, ' ').replace(/\s+/g, ' ').trim();
  // A block cut off before its closing tag (a truncated record) is still a protocol block, not typed words.
  return NOT_TYPED.test(text.trim()) || /^<[a-z_][a-z0-9_-]*[\s>]/i.test(words) ? '' : words;
}

/** `id`: line and position in it, so a line with a delivery and words yields two messages. */
type Typed = { id: string; line: number; text: string };

/**
 * The body of each Gugu delivery a person sent (`from_type="human"`): their words, drawn as their own card. An
 * agent's delivery folds into a "Received N messages" row by design, and an envelope without from_type is told apart
 * only by the host's roster, which the replay has not: neither is expected as a card.
 */
const DELIVERY_BODY = /<gugu_delivery\b([^>]*)>\s*(?:<message_context>[\s\S]*?<\/message_context>\s*)?<!\[CDATA\[([\s\S]*?)\]\]>/g;

/**
 * As a reader sees it: a link or mention shows its label (`@[name](aid:…)` → `@name`), and a line's block marker
 * (`1. `, `- `, `> `, `# `) is drawn as a list number, bullet, quote bar or heading, not as text.
 */
const shownText = (text: string) => text.replace(/\[([^\]]*)\]\([^)\s]*\)/g, '$1')
  .replace(/^[ \t]*(?:\d+[.)]|[-*+]|>|#{1,6})[ \t]+/gm, '').replace(/\s+/g, ' ').trim();

/** Everything one input line shows a reader: each person's delivery, then what the person typed around them. */
/**
 * What a delivered body says to a person: the lines telling the agent where an attachment is, and an attachment
 * message's own lines (`[附件] name`, `[Size]`, `[Kind]`, then `[Caption]` and its words), are how files travel, not
 * words; the file is drawn as a file. Only the rest, or the caption, is read.
 */
const ATTACHMENT_LINE = /^\[(?:Folder file gugu-file:\/\/|Image attached|File at local path:|Not on this computer\.|Deleted: there are no bytes|File saved at local path:|File not saved:)/;
function spokenBody(body: string): string {
  const lines = body.split('\n').filter((line) => !ATTACHMENT_LINE.test(line));
  if (!lines[0]?.startsWith('[附件] ')) return lines.join('\n');
  const caption = lines.indexOf('[Caption]');
  return caption < 0 ? '' : lines.slice(caption + 1).join('\n');
}

function lineMessages(text: string): string[] {
  const out = [...text.matchAll(DELIVERY_BODY)].filter((m) => /\bfrom_type="human"/.test(m[1]!))
    .map((m) => shownText(spokenBody(m[2]!))).filter(Boolean);
  const words = typedWords(text);
  return words ? [...out, shownText(words)] : out;
}

/** The fields of a raw record line this stage reads (Claude and Codex); everything else is ignored. */
type Block = { type?: string; text?: string };
type RawLine = {
  type?: string; uuid?: string; parentUuid?: string | null; isSidechain?: boolean; isMeta?: boolean;
  message?: { content?: string | Block[] };
  attachment?: { type?: string; prompt?: string | Block[] };
  payload?: { type?: string; role?: string; num_turns?: number; content?: Block[] };
};

/**
 * What the person typed in a record prefix, read off the raw JSON lines. Claude: `user` lines (not meta, not tool
 * results) and steering attachments (`queued_command`), on the branch the last line continues (a rewind re-parents).
 * Codex: user `message` items, minus the turns a `thread_rolled_back` takes back.
 */
function rawTyped(harness: Harness, lines: string[]): Typed[] {
  const rows = lines.map((line) => { try { return JSON.parse(line) as RawLine; } catch { return {} as RawLine; } });
  const typed: Typed[] = [];
  if (harness === 'claude') {
    // The tree rule (record-tree.ts), from the raw lines: only a person's prompt or a revert mark forks, when its parent
    // is a known line other than the newest one; every line from that parent's first other child up to it is dropped.
    const at = new Map<string, number>();
    const dropped = new Set<number>();
    let leaf: string | null = null;
    rows.forEach((row, i) => {
      if (typeof row.uuid !== 'string' || row.isSidechain) return;
      const content = row.message?.content;
      const person = row.type === 'user' && !row.isMeta
        && !(Array.isArray(content) && content.some((b) => b?.type === 'tool_result'));
      const parent = typeof row.parentUuid === 'string' ? row.parentUuid : null;
      if (person && parent !== null && parent !== leaf && at.has(parent)) {
        const first = rows.findIndex((r, j) => j > at.get(parent)! && j < i && r.parentUuid === parent);
        for (let j = first; first >= 0 && j < i; j += 1) dropped.add(j);
      }
      at.set(row.uuid, i);
      leaf = row.uuid;
    });
    rows.forEach((row, i) => {
      if (dropped.has(i)) return;
      let parts: string | Block[] | undefined = undefined;
      if (row.type === 'user' && !row.isMeta) parts = row.message?.content;
      else if (row.type === 'attachment' && row.attachment?.type === 'queued_command') parts = row.attachment.prompt;
      const text = typeof parts === 'string' ? parts : Array.isArray(parts)
        ? parts.filter((b) => b?.type === 'text').map((b) => b.text).join('\n') : '';
      lineMessages(text).forEach((words, k) => typed.push({ id: `${i + 1}:${k}`, line: i + 1, text: words }));
    });
    return typed;
  }
  // A rollback takes back whole turns (`task_started` opens one), some of which hold no user message.
  const turns: Typed[][] = [];
  rows.forEach((row, i) => {
    const p: NonNullable<RawLine['payload']> = row.payload ?? {};
    if (row.type === 'event_msg' && p.type === 'task_started') { turns.push([]); return; }
    if (row.type === 'event_msg' && p.type === 'thread_rolled_back') {
      turns.splice(Math.max(0, turns.length - (p.num_turns ?? 0)));
      return;
    }
    if (row.type !== 'response_item' || p.type !== 'message' || p.role !== 'user') return;
    const text = (p.content ?? []).filter((b) => b?.type === 'input_text').map((b) => b.text).join('\n');
    const words = typedWords(text);
    if (!turns.length) turns.push([]);
    if (words) turns.at(-1)!.push({ id: `${i + 1}:0`, line: i + 1, text: words });
  });
  return turns.flat();
}

/**
 * One host queue row an input line came from, before the record has it: each delivery its own row (envelope and all),
 * typed words one more. The record may merge them into one line (#4661); the queue never does.
 */
type Arrival = { line: number; part: number; text: string };

const DELIVERY_BLOCK = /<gugu_delivery\b[\s\S]*?<\/gugu_delivery>/g;

/** The input lines among `lines` (1-based numbers from `from`): user lines and steering attachments, Claude or Codex. */
function rawInputs(harness: Harness, lines: string[], from: number): Arrival[] {
  return lines.flatMap((line, i) => {
    let row: RawLine;
    try { row = JSON.parse(line); } catch { return []; }
    let text = '';
    if (harness === 'claude') {
      const parts = row.type === 'user' && !row.isMeta ? row.message?.content
        : row.type === 'attachment' && row.attachment?.type === 'queued_command' ? row.attachment.prompt : null;
      text = typeof parts === 'string' ? parts : Array.isArray(parts) ? parts.filter((b) => b?.type === 'text').map((b) => b.text).join('\n') : '';
    } else if (row.type === 'response_item' && row.payload?.type === 'message' && row.payload?.role === 'user') {
      text = (row.payload.content ?? []).filter((b) => b?.type === 'input_text').map((b) => b.text).join('\n');
    }
    if (!text.trim() || NOT_TYPED.test(text.trim())) return [];
    const rest = text.replace(DELIVERY_BLOCK, '').trim();
    return [...(text.match(DELIVERY_BLOCK) ?? []), ...(rest ? [rest] : [])].map((part, k) => ({ line: from + i, part: k, text: part }));
  });
}

function prefixes(count: number): number[] {
  if (count <= MAX_STEPS) return Array.from({ length: count }, (_, i) => i + 1);
  const picked = new Set<number>();
  for (let i = 1; i <= MAX_STEPS; i += 1) picked.add(Math.max(1, Math.round((i * count) / MAX_STEPS)));
  return [...picked].sort((a, b) => a - b);
}

async function inputs(): Promise<{ name: string; harness: Harness; file: string }[]> {
  const out: { name: string; harness: Harness; file: string }[] = [];
  for (const file of await readdir(FIXTURES)) {
    if (!file.endsWith('.jsonl')) continue;
    const harness: Harness | null = file.startsWith('claude-') ? 'claude' : file.startsWith('codex-') ? 'codex' : null;
    if (harness) out.push({ name: `fixture-${basename(file, '.jsonl')}`, harness, file: join(FIXTURES, file) });
  }
  for (const dir of [RECORDS, REAL]) {
    for (const file of await readdir(dir).catch(() => [] as string[])) {
      const match = /^(claude|codex)-(.+)\.jsonl$/.exec(file);
      if (match) out.push({ name: `record-${match[2]}`, harness: match[1] as Harness, file: join(dir, file) });
    }
  }
  return out;
}

it('folds every record into per-prefix timeline snapshots', { timeout: 1_800_000 }, async () => {
  await mkdir(OUT, { recursive: true });
  for (const input of await inputs()) {
    const lines = (await readFile(input.file, 'utf8')).split('\n').filter((line) => line.trim());
    const counts = prefixes(lines.length);
    let error: string | null = null;
    let live: Awaited<ReturnType<typeof foldLive>> = { table: {}, keys: [] };
    let cold: unknown[] = [];
    try {
      live = await foldLive(input.harness, lines, counts);
      cold = await foldCold(input.harness, lines);
    } catch (caught) {
      error = caught instanceof Error ? caught.message : String(caught);
    }
    const steps = live.keys.map((keys, i) => ({
      lines: counts[i]!,
      keys,
      expected: rawTyped(input.harness, lines.slice(0, counts[i]!)),
      arrivals: rawInputs(input.harness, lines.slice(i ? counts[i - 1]! : 0, counts[i]!), (i ? counts[i - 1]! : 0) + 1),
    }));
    await writeFile(join(OUT, `${input.name}.json`), JSON.stringify({ name: input.name, harness: input.harness, table: live.table, steps,
      cold: { lines: lines.length, turns: cold, expected: rawTyped(input.harness, lines) }, error, lines }));
  }
});
