/**
 * Render-verify, harness entry layer (render-verify/穷举设计.md §六), record side: a harness's real record read by its real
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
import { readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import { createSessionTimeline } from '../../../../session-core/src/session-record/timeline';
import { provenance } from './provenance';
import { decodeRecord, handFedSource, timelineOptions, type Harness } from '../../../../session-core/tooling/render-verify/record-ops';

const DIR = process.env.RV_ENTRY_DIR;

/** One element of a turn, as the record holds it. */
type Shape = { kind: 'person' | 'delivery' | 'words' | 'thinking' | 'tool'; id: string; size?: number; attachments?: number; native?: boolean };
function shapeOf(turn: TranscriptTurn): Shape[] {
  return turn.items.flatMap((item): Shape[] => {
    const one = item as { kind: string; id: string; role?: string; text?: string; attachments?: unknown[]; _meta?: Record<string, unknown>; toolCallId?: string };
    if (one.kind === 'message' && one.role === 'user') {
      const delivery = readDeliveryEnvelope(one.text ?? '');
      return [{ kind: delivery ? 'delivery' : 'person', id: delivery?.segments.map((s) => s.facts?.messageId).join(',') || one.id,
        attachments: one.attachments?.length ?? 0, native: typeof one._meta?.guguClientMessageId === 'string' }];
    }
    if (one.kind === 'message') return [{ kind: 'words', id: one.id, size: one.text?.length ?? 0 }];
    if (one.kind === 'thinking') return [{ kind: 'thinking', id: one.id }];
    if (one.toolCallId) return [{ kind: 'tool', id: one.toolCallId }];
    return [];
  });
}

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
        const turns = timeline.getSnapshot({ limit: 500 }).turns as unknown as TranscriptTurn[];
        timeline.dispose();
        const shapes = turns.map((turn) => ({ turn: turn.id, outcome: turn.outcome?.kind ?? null, items: shapeOf(turn) }));
        // The facts the exhaustive world takes as variants.
        const facts = shapes.map(({ turn, items }) => {
          const words = items.map((s, i) => (s.kind === 'words' ? i : -1)).filter((i) => i >= 0);
          const lastWords = words.at(-1) ?? -1;
          const inserts = items.map((s, i) => (i > 0 && (s.kind === 'delivery' || s.kind === 'person') ? i : -1)).filter((i) => i >= 0);
          return { turn, inserts: inserts.length, insertsAfterLastWords: inserts.filter((i) => i > lastWords).length,
            attachments: items.reduce((n, s) => n + (s.attachments ?? 0), 0), userLinesWithClientId: items.filter((s) => s.native).length };
        });
        mkdirSync('.report', { recursive: true });
        writeFileSync(`.report/entry-record-${harness}-${file}.json`, JSON.stringify({ code: code?.line, harness, file, turns: shapes.length, facts, shapes }, null, 2));
        console.warn(`[render-verify entry] ${harness} ${file}: ${shapes.length} turns`);
        for (const f of facts.filter((f) => f.inserts)) console.warn(`  ${f.turn}: ${f.inserts} inserted, ${f.insertsAfterLastWords} written after the turn's last words; ${f.attachments} attachments; ${f.userLinesWithClientId} with a client id`);
        expect(turns.length).toBeGreaterThan(0);
      });
    }
  }
});
