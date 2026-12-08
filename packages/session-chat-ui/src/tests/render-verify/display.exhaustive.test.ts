/**
 * Render-verify, display messages × timing, state layer: every family of exhaustive-world.ts, every interleaving, the
 * rules after every event. Output: .report/exhaustive-<family>.json (each rule's violations: count and the shortest event
 * string). Report-only until the unified fix: dev breaks rules the spec lists (§五).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import type { TranscriptTurn } from '@session-chat/model';
import { describe, expect, it } from 'vitest';
import { provenance } from './provenance';
import { approvals, CHANGES, closeReason, FAMILIES, interleavings, judge, LETTER_NOTE, sends, stages, World, type Seen, type Variant } from './exhaustive-world';

/** Findings are kept apart by the record's shape (a harness's): what one shape breaks another may not. */
/** A record that does not name the runtime's turn (no prompt receipt) holds the same turn under its own id
 * (`rec-turn-N` for the runtime's `ref:N`): the rules judge what is drawn, so the turn's name is taken out of the ids;
 * that the rows changed their key at the hand-over is reported on its own. */
const unturned = (id: string) => id.replace(/^(rv-claude:)(?:ref:|rec-turn-)(\d+)(?=:|$)/, '$1turn$2');
const sameTurn = (page: Seen[], v: Variant): Seen[] => (v.recordNamesTurn ? page : page.map((s) => ({ ...s, id: unturned(s.id), ...(s.paragraph ? { paragraph: unturned(s.paragraph) } : {}) })));

const recordShape = (v: Variant) => (v.hostDropsAcceptedOnFailure ? ' [host drops an accepted row when the turn fails]' : '') + (v.recordInsertsNextTurn ? ' [record: inserts as the next turn]' : v.recordAnswerFirst ? ' [record: answer first]' : '');

describe('render-verify: display messages × timing, exhaustive', () => {
  const code = provenance();
  console.warn(code.line);
  for (const family of FAMILIES) {
    it(family.name, { timeout: 600_000 }, async () => {
      const paths = interleavings(family.lanes).filter(family.legal).map((p) => [...p, ...family.tail]);
      const byRule = new Map<string, { count: number; shortest: string; detail: string; variant: Variant }>();
      let steps = 0;
      const started = performance.now();
      for (const variant of family.variants) {
        for (const path of paths) {
          const world = new World(variant);
          await world.start();
          let raw: Seen[] = world.page();
          let before: Seen[] | null = sameTurn(raw, variant);
          const insertedAt = new Map<string, number>();
          /** The paragraph open when the turn was stopped or failed (X, Z): its mark belongs there. */
          let closedByStop: string | undefined;
          for (const [step, letter] of path.entries()) {
            if (letter === 'X' || letter === 'Z') closedByStop = before?.find((s) => s.open)?.paragraph;
            world.apply(letter);
            const rawNow = world.page();
            const now = sameTurn(rawNow, variant);
            const rekeyed = raw.filter((b) => !rawNow.some((n) => n.id === b.id) && rawNow.some((n) => n.id !== b.id && unturned(n.id) === unturned(b.id))).map((b) => b.id);
            raw = rawNow;
            steps += 1;
            if (process.env.RV_DEBUG && path.join(' ') === process.env.RV_DEBUG && JSON.stringify(variant) === (process.env.RV_DEBUG_VARIANT ?? JSON.stringify(variant))) {
              console.warn(`[debug] ${letter}: ${JSON.stringify(now)}`);
              if (letter === 'H' || letter === 'E') console.warn(`[debug] turns: ${JSON.stringify((world.timeline.getSnapshot({ limit: 500 }).turns as TranscriptTurn[]).map((t) => ({ id: t.id, items: t.items.map((i) => i.id) })))}`);
            }
            for (const s of now) if ((s.stage || s.insert) && !insertedAt.has(s.id)) insertedAt.set(s.id, step);
            // What the hand-over (H) changes is rule 8's: the record may only add what the live stream did not have.
            const found = [...judge(before, now, insertedAt, step), ...stages(now, world.rewound ? 'none' : world.mine, world.receipted, world.mine_ids()), ...approvals(now, path.slice(0, step + 1)), ...sends(now, path.slice(0, step + 1)), ...closeReason(now, closedByStop),
              ...(rekeyed.length ? [{ rule: 'rows change their key (record does not name the turn)', detail: `re-keyed: ${rekeyed.join(', ')}` }] : [])]
              // A rewind is the one way what appeared may go (§三 7): what came after the rewound message.
              .filter((f) => !(letter === 'B' && f.rule.startsWith('R7')));
            for (const f of found.map((f) => (letter === 'H' && CHANGES.test(f.rule) ? { rule: `R8 hand-over changes what was drawn (${f.rule})`, detail: f.detail } : f))) {
              const string = path.slice(0, step + 1).join(' ');
              const key = `${f.rule}${recordShape(variant)}`;
              const seen = byRule.get(key);
              if (!seen || string.length < seen.shortest.length) byRule.set(key, { count: (seen?.count ?? 0) + 1, shortest: string, detail: f.detail, variant });
              else seen.count += 1;
            }
            before = now;
          }
          // 10. A page opened now (refresh, reopen) shows what was seen live in the same order.
          const opened = sameTurn(await world.cold(), variant);
          const common = before!.filter((b) => opened.some((o) => o.id === b.id)).map((b) => b.id);
          const coldOrder = opened.filter((o) => common.includes(o.id)).map((o) => o.id);
          const missing = before!.filter((b) => !opened.some((o) => o.id === b.id)).map((b) => b.id);
          for (const f of [...(common.join('|') !== coldOrder.join('|') ? [{ rule: 'R10 reopen keeps the order', detail: `live ${common.join(' < ')}; reopened ${coldOrder.join(' < ')}` }] : []),
            ...(missing.length ? [{ rule: 'R10 reopen shows what was seen', detail: `missing on reopen: ${missing.join(', ')}` }] : [])]) {
            const string = `${path.join(' ')} O`;
            const key = `${f.rule}${recordShape(variant)}`;
            const seen = byRule.get(key);
            if (!seen || string.length < seen.shortest.length) byRule.set(key, { count: (seen?.count ?? 0) + 1, shortest: string, detail: f.detail, variant });
            else seen.count += 1;
          }
          world.timeline.dispose();
        }
      }
      const ms = performance.now() - started;
      const report = { code: code.line, family: family.name, letters: LETTER_NOTE, strings: paths.length * family.variants.length, steps, msPerStep: +(ms / steps).toFixed(2),
        violations: Object.fromEntries([...byRule].map(([rule, v]) => [rule, v])) };
      mkdirSync('.report', { recursive: true });
      writeFileSync(`.report/exhaustive-${family.name.replace(/\W+/g, '-')}.json`, JSON.stringify(report, null, 2));
      console.warn(`[render-verify exhaustive] ${family.name}: ${report.strings} strings, ${steps} steps, ${report.msPerStep} ms/step`);
      for (const [rule, v] of byRule) console.warn(`  ${rule}: ${v.count}× — shortest ${v.shortest} (record ${v.variant.recordKeepsCutAnswer ? 'keeps' : 'drops'} the cut answer, ${v.variant.recordNamesTurn ? 'names' : 'does not name'} the turn${v.variant.recordAnswerFirst ? ', writes the answer before what came in during it' : ''}${v.variant.recordInsertsNextTurn ? ', writes what came in during it as the next turn' : ''}): ${v.detail}`);
      expect(steps).toBeGreaterThan(0);
    });
  }
});
