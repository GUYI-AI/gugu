/**
 * Render-verify, stage 1 (node): fold native records through the product timeline (createSessionTimeline) into the
 * snapshots the session page would receive, one per record prefix, and write them for the browser stage
 * (src/tests/render-verify/render-verify.contract.test.tsx) to replay frame by frame.
 *
 * Inputs: every Claude / Codex fixture under session-core's __fixtures__ (blind run) and the hand-cut records in
 * src/tests/render-verify/records/ (one per reported defect). Output: src/tests/render-verify/.folded/<name>.json.
 *
 * Each prefix also carries `expected`: what the person typed, counted from the raw lines without the product's
 * reader (rawTyped below). An expectation taken from the folded turns would share any mistake the reader makes —
 * words it drops or glues to something else would vanish from the expectation too.
 */
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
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
const MAX_STEPS = 24;

type Harness = 'claude' | 'codex';

async function stageAndFold(harness: Harness, lines: string[]): Promise<unknown[]> {
  const root = await mkdtemp(join(tmpdir(), `render-verify-${harness}-`));
  try {
    let source: SessionRecordSource;
    if (harness === 'claude') {
      await mkdir(join(root, '-work-repo'), { recursive: true });
      await writeFile(join(root, '-work-repo', `${SESSION}.jsonl`), lines.join('\n') + '\n');
      source = createClaudeJsonlSource({ harness: 'claude', providerSessionId: SESSION, roots: [root] }, { readMode: 'snapshot' });
    } else {
      const day = join(root, '2026', '06', '18');
      await mkdir(day, { recursive: true });
      await writeFile(join(day, `rollout-2026-06-18T07-03-21-${THREAD}.jsonl`), lines.join('\n') + '\n');
      source = createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD, roots: [root] }, { readMode: 'snapshot' });
    }
    const timeline = await createSessionTimeline(source, { sessionId: `rv-${harness}`, now: () => Date.parse('2026-12-05T00:00:00Z') });
    try { return [...timeline.getSnapshot({ limit: 200 }).turns]; } finally { timeline.dispose(); }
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
const DELIVERY_BODY = /<gugu_delivery\b([^>]*)>\s*<!\[CDATA\[([\s\S]*?)\]\]>/g;

/** As a reader sees it: a link or mention shows its label (`@[name](aid:…)` → `@name`). */
const shownText = (text: string) => text.replace(/\[([^\]]*)\]\([^)\s]*\)/g, '$1').replace(/\s+/g, ' ').trim();

/** Everything one input line shows a reader: each person's delivery, then what the person typed around them. */
function lineMessages(text: string): string[] {
  const out = [...text.matchAll(DELIVERY_BODY)].filter((m) => /\bfrom_type="human"/.test(m[1]!))
    .map((m) => shownText(m[2]!)).filter(Boolean);
  const words = typedWords(text);
  return words ? [...out, shownText(words)] : out;
}

/**
 * What the person typed in a record prefix, read off the raw JSON lines. Claude: `user` lines (not meta, not tool
 * results) and steering attachments (`queued_command`), on the branch the last line continues (a rewind re-parents).
 * Codex: user `message` items, minus the turns a `thread_rolled_back` takes back.
 */
function rawTyped(harness: Harness, lines: string[]): Typed[] {
  const rows = lines.map((line) => { try { return JSON.parse(line) as Record<string, any>; } catch { return {}; } });
  const typed: Typed[] = [];
  if (harness === 'claude') {
    const byUuid = new Map<string, number>();
    rows.forEach((row, i) => { if (typeof row.uuid === 'string') byUuid.set(row.uuid, i); });
    const branch = new Set<number>();
    let at = rows.findLastIndex((row) => typeof row.uuid === 'string');
    while (at >= 0 && !branch.has(at)) {
      branch.add(at);
      at = byUuid.get(rows[at]!.parentUuid) ?? -1;
    }
    rows.forEach((row, i) => {
      if (!branch.has(i)) return;
      let parts: unknown = null;
      if (row.type === 'user' && !row.isMeta) parts = row.message?.content;
      else if (row.type === 'attachment' && row.attachment?.type === 'queued_command') parts = row.attachment.prompt;
      const text = typeof parts === 'string' ? parts : Array.isArray(parts)
        ? parts.filter((b: any) => b?.type === 'text').map((b: any) => b.text).join('\n') : '';
      lineMessages(text).forEach((words, k) => typed.push({ id: `${i + 1}:${k}`, line: i + 1, text: words }));
    });
    return typed;
  }
  rows.forEach((row, i) => {
    const p = row.payload ?? {};
    if (row.type === 'event_msg' && p.type === 'thread_rolled_back') {
      typed.splice(Math.max(0, typed.length - (p.num_turns ?? 0)));
      return;
    }
    if (row.type !== 'response_item' || p.type !== 'message' || p.role !== 'user') return;
    const text = (p.content ?? []).filter((b: any) => b?.type === 'input_text').map((b: any) => b.text).join('\n');
    const words = typedWords(text);
    if (words) typed.push({ id: `${i + 1}:0`, line: i + 1, text: words });
  });
  return typed;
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

it('folds every record into per-prefix timeline snapshots', { timeout: 600_000 }, async () => {
  await mkdir(OUT, { recursive: true });
  for (const input of await inputs()) {
    const lines = (await readFile(input.file, 'utf8')).split('\n').filter((line) => line.trim());
    const steps: { lines: number; turns: unknown[]; expected: Typed[] }[] = [];
    let error: string | null = null;
    for (const count of prefixes(lines.length)) {
      try {
        const prefix = lines.slice(0, count);
        steps.push({ lines: count, turns: await stageAndFold(input.harness, prefix), expected: rawTyped(input.harness, prefix) });
      } catch (caught) {
        error = `prefix ${count}: ${caught instanceof Error ? caught.message : String(caught)}`;
        break;
      }
    }
    await writeFile(join(OUT, `${input.name}.json`), JSON.stringify({ name: input.name, harness: input.harness, steps, error }));
  }
});
