import { describe, expect, it } from 'vitest';
import { recordProjection } from '../../../session-core/src/session-record/test-support';
import { HARNESS_RECORDS, harnessRecord } from '../../../../tests/support/harnessRecords';
import { defaultChatTranslator as translate } from '../localization';
import { unit, type ItemSegmenter, type RenderUnit, type SegmentCtx } from '../core/units';
import type { TranscriptTurn } from '../model';
import { appendActivityUnits, preserveActivityIds, trailingActivity } from './agent-activity';
import { announcedDayKey, canSplitAt, prependCommittedUnits } from './committed-tier';
import { flattenTier, lastConversationMessage } from './flatten';

// The committed tier grows at both ends from the rows it already has. These hold both directions against the tier
// flattened from nothing, over every harness's recorded sessions and over tiers drawn from a seed.
const AGENT = 'user:11111111-1111-4111-8111-111111111111';
const segmenters = new Proxy({}, { get: (_target, kind: string) => ({ kind, segment: (item: unknown) => [unit(kind, item as never, item as never, { key: 'self' })] }) }) as Record<string, ItemSegmenter>;
const LAYOUTS = { session: {}, 'session, folded': { foldTurnProcess: true }, conversation: { agentConversation: true } } as const;
const context = (layout: keyof typeof LAYOUTS) => ({ actor: (id: string) => id === AGENT ? { id, type: 'agent', name: 'd3' } : null, chatName: () => null, translate,
  active: false, settled: true, latestTurnId: '', expanded: () => false, pendingToolCallIds: () => new Set(), terminalSnapshot: () => null, plan: () => null, caches: {},
  ...LAYOUTS[layout] }) as unknown as SegmentCtx;

/**
 * Rows as drawn, and the seam the tier ends in. A row's `activityGroup` is the summary carried for the next join, read
 * only from a tier's last row: rows inside an exchange hold whatever it was when they were laid.
 */
const plain = (units: readonly RenderUnit[]) => JSON.parse(JSON.stringify({
  rows: units.map(({ activityGroup: _carried, ...row }) => row), ends: trailingActivity(units) })) as unknown;

function random(seed: number) {
  let state = seed >>> 0;
  return (below: number) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) % below;
  };
}

const DAY = 86_400_000;
/** A tier of the turns the layout rules tell apart: who opened it, whether it has a clock, how it ended, what it holds. */
function drawnTier(seed: number, length: number): TranscriptTurn[] {
  const pick = random(seed);
  let at = 1_800_000_000_000;
  return Array.from({ length }, (_unused, index) => {
    const seq = index + 1;
    const id = (tail: string) => `s:turn:s${seq}:${tail}`;
    const step = (tail: string) => ({ kind: 'execute-tool-call', id: id(`tool:${tail}`), seq: 2, toolCallId: `${seq}${tail}`, title: 'Run', status: pick(9) ? 'done' : 'error', command: 'ls', outputText: 'o' });
    const said = (tail: string, text: string) => ({ kind: 'message', id: id(`message:${tail}`), seq: 9, role: 'assistant', text });
    const steps = Array.from({ length: pick(4) }, (_step, n) => step(String.fromCharCode(97 + n)));
    const delivery = { kind: 'message', id: id('message:in'), seq: 0, role: 'user', text:
      `<gugu_delivery route="chat" chat="dm-1" chat_kind="dm" from="d3" from_id="${AGENT}" from_type="agent" msg="msg:${String(seq).padStart(8, '0')}-0000-4000-8000-000000000000">\n<![CDATA[ping]]>\n  <arrival>reply with message_send</arrival>\n</gugu_delivery>` };
    const send = { kind: 'mcp-tool-call', id: id('tool:send'), seq: 3, toolCallId: `send${seq}`, server: 'gugu', tool: 'message_send', status: 'done', title: 'message_send',
      rawInput: JSON.stringify({ chat_id: 'dm-1', to_user_ids: [AGENT], text: 'pong' }), outputText: `sent (id=msg:${String(seq).padStart(8, 'a')}-aaaa-4aaa-8aaa-aaaaaaaaaaaa)` };
    const shapes: Array<() => Partial<TranscriptTurn> & { items: unknown[] }> = [
      () => ({ items: [{ kind: 'message', id: id('message:u'), seq: 0, role: 'user', text: 'ask' }, { kind: 'thinking', id: id('thinking:t'), seq: 1, text: 'hm', status: 'done' }, ...steps, said('r', 'answer')] }),
      () => ({ items: [{ kind: 'message', id: id('message:u'), seq: 0, role: 'user', text: 'ask' }, ...steps, said('mid', 'working'), step('z'), said('r', 'answer')] }),
      () => ({ items: [delivery, ...steps, send, said('silent', '[NO_REPLY]')] }),
      () => ({ items: [delivery, send, said('r', 'told them')] }),
      // No opening words: the turn can join the fold before it.
      () => ({ items: [...steps, step('y'), said('r', 'more')] }),
      // The agent woke itself: it can carry on the turn before it.
      () => ({ initiator: 'agent', trigger: { kind: 'agent' }, items: [{ kind: 'background-command-done-tool-call', id: id('tool:done'), seq: 1, toolCallId: `done${seq}`, title: 'done', status: 'done' }, ...steps, said('r', 'it finished')] } as never),
      () => ({ initiator: 'agent', items: [{ kind: 'thinking', id: id('thinking:t'), seq: 1, text: 'nothing to say', status: 'done' }] } as never),
      () => ({ items: [{ kind: 'message', id: id('message:u'), seq: 0, role: 'user', text: 'ask' }] }),
    ];
    const shape = shapes[pick(shapes.length)]!();
    at += pick(5) === 0 ? DAY + pick(DAY) : 1_000 + pick(600_000);
    const outcome = [{ kind: 'done' }, { kind: 'done' }, { kind: 'done' }, { kind: 'cancelled' }, { kind: 'error' }, undefined][pick(6)];
    return { id: `s:turn:s${seq}`, seq, initiator: 'user', ...(pick(6) ? { startedAt: at, endedAt: at + 500 } : {}), ...(outcome ? { outcome } : {}), ...shape } as unknown as TranscriptTurn;
  });
}

/** One recorded session's turns, under ids no other session's turns have. */
async function recordedTier(name: string): Promise<TranscriptTurn[]> {
  const { entries } = await harnessRecord(name);
  const own = (value: unknown): unknown => Array.isArray(value) ? value.map(own)
    : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, field]) => [key, key === 'id' && typeof field === 'string' ? `${name}:${field}` : own(field)]))
      : value;
  return recordProjection(entries).turns.map(turn => own(JSON.parse(turn)) as TranscriptTurn);
}

/** Every way of reaching `tier` by a page in front of what was there, and what each cost. */
function prepends(tier: readonly TranscriptTurn[], ctx: SegmentCtx) {
  const whole = flattenTier(tier, ctx, segmenters);
  const outcomes = { kept: 0, rebuilt: 0 };
  for (let added = 1; added < tier.length; added++) {
    const old = tier.slice(added);
    const oldUnits = flattenTier(old, ctx, segmenters);
    let flattened = 0;
    const units = prependCommittedUnits(old, oldUnits, tier, ctx, (turns) => { flattened += turns.length; return flattenTier(turns, ctx, segmenters); });
    if (!units) { outcomes.rebuilt++; continue; }
    outcomes.kept++;
    expect(plain(units), `page of ${added}`).toEqual(plain(preserveActivityIds(oldUnits, whole.map(row => ({ ...row })))));
    // The work is the page's, whatever was already there: the page, and the turns up to a cut no further in than it.
    expect(flattened).toBeLessThanOrEqual(3 * added);
    const reused = units.filter(row => oldUnits.includes(row)).length;
    expect(oldUnits.length - reused).toBeLessThanOrEqual(flattenTier(old.slice(0, added), ctx, segmenters).length);
  }
  return outcomes;
}

describe.each(Object.keys(LAYOUTS) as Array<keyof typeof LAYOUTS>)('the committed tier in the %s layout', (layout) => {
  const ctx = context(layout);

  it('flattens to the same rows whole or split where a split is allowed', () => {
    for (let seed = 1; seed <= 40; seed++) {
      const tier = drawnTier(seed, 24);
      const whole = flattenTier(tier, ctx, segmenters);
      for (let cut = 1; cut < tier.length; cut++) {
        if (!canSplitAt(tier, cut, ctx)) continue;
        const head = flattenTier(tier.slice(0, cut), ctx, segmenters);
        const tail = flattenTier(tier.slice(cut), ctx, segmenters, undefined, head.at(-1)?.kind, announcedDayKey(head),
          lastConversationMessage(head), trailingActivity(head), head.at(-1));
        expect(plain(appendActivityUnits(head, tail)), `seed ${seed} cut ${cut}`).toEqual(plain(whole));
      }
    }
  });

  it('gains an older page as the rows of the whole tier, flattening only that page', () => {
    const outcomes = { kept: 0, rebuilt: 0 };
    for (let seed = 1; seed <= 40; seed++) {
      const { kept, rebuilt } = prepends(drawnTier(seed, 24), ctx);
      outcomes.kept += kept;
      outcomes.rebuilt += rebuilt;
    }
    // The rule is worth having only while most pages land without a rebuild.
    expect(outcomes.kept).toBeGreaterThan(outcomes.rebuilt * 2);
  });

  it('reaches the same rows page after page as in one read', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const tier = drawnTier(seed, 60);
      const page = 1 + (seed % 7);
      let from = tier.length - page;
      let units = flattenTier(tier.slice(from), ctx, segmenters);
      while (from > 0) {
        const next = Math.max(0, from - page);
        units = prependCommittedUnits(tier.slice(from), units, tier.slice(next), ctx, turns => flattenTier(turns, ctx, segmenters))
          ?? preserveActivityIds(units, flattenTier(tier.slice(next), ctx, segmenters));
        from = next;
      }
      expect(plain(units), `seed ${seed}`).toEqual(plain(preserveActivityIds(units, flattenTier(tier, ctx, segmenters))));
    }
  });

  it('holds for every harness\'s recorded sessions, each alone and all in one tier', async () => {
    const sessions = await Promise.all(HARNESS_RECORDS.map(recordedTier));
    let kept = 0;
    for (const tier of [...sessions, sessions.flat()]) kept += prepends(tier, ctx).kept;
    expect(kept).toBeGreaterThan(0);
  });
});
