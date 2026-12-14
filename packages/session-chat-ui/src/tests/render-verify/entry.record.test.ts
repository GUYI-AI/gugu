/**
 * Render-verify, harness entry layer, record side: a harness's real record read by its real
 * reader into the timeline, laid out per turn as the shape the exhaustive world assumes for it: in which order the
 * person's messages, the agent's words and its tool calls stand; whether a message that came in during an answer is
 * written before or after that answer (the exhaustive variant `recordAnswerFirst`); whether the user lines keep their
 * attachments and their native ids (a hand-over keeps rows by them).
 *
 * The live side (the raw ACP log through the real transport decode and reducer) is compared against this once paired
 * recordings exist (dc28fb3f). Records are real sessions, kept out of the repo: RV_ENTRY_DIR=<dir>/<harness>/*.jsonl.
 * Output: .report/entry-record.json.
 */
import '../../../../session-core/vitest.setup';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { TranscriptTurn } from '@session-chat/model';
import { createSessionTimeline } from '../../../../session-core/src/session-record/timeline';
import { provenance } from './provenance';
import { factsOf, shapeOf } from './entry-shape';
import { decodeRecord, handFedSource, timelineOptions, type Harness } from '../../../../session-core/tooling/render-verify/record-ops';

const DIR = process.env.RV_ENTRY_DIR;

describe.skipIf(!DIR)('render-verify entry layer: record side', () => {
  const code = DIR ? provenance() : undefined;
  if (code) console.warn(code.line);
  for (const harness of ['claude', 'codex'] as Harness[]) {
    const dir = DIR ? join(DIR, harness) : '';
    const files = dir && existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.jsonl')) : [];
    for (const file of files) {
      it(`${harness} ${file}`, async () => {
        const record = await decodeRecord(harness, join(dir, file), file);
        const timeline = await createSessionTimeline(handFedSource(record.locator, record.ops).source, timelineOptions(harness));
        const turns = (await timeline.getSnapshot({ limit: 500 })).turns as unknown as TranscriptTurn[];
        timeline.dispose();
        const shapes = turns.map((turn) => ({ turn: turn.id, outcome: turn.outcome?.kind ?? null, items: shapeOf(turn) }));
        // The facts the exhaustive world takes as variants.
        const facts = shapes.map(({ turn, items }) => ({ turn, ...factsOf(items) }));
        mkdirSync('.report', { recursive: true });
        writeFileSync(`.report/entry-record-${harness}-${file}.json`, JSON.stringify({ code: code?.line, harness, file, turns: shapes.length, facts, shapes }, null, 2));
        console.warn(`[render-verify entry] ${harness} ${file}: ${shapes.length} turns`);
        for (const f of facts.filter((f) => f.inserts)) console.warn(`  ${f.turn}: ${f.inserts} inserted, ${f.insertsAfterLastWords} written after the turn's last words; ${f.attachments} attachments; ${f.userLinesWithClientId} with a client id`);
        expect(turns.length).toBeGreaterThan(0);
      });
    }
  }
});
