/**
 * Render-verify, harness entry layer, live side: a session's raw ACP log replayed into a real runtime (the v2
 * transport decode, the session cell, the reducer) with the agent played back from the log, laid out per turn as the
 * same shape the record side gives for that session's own record, and the two set side by side.
 *
 * The replay proves itself first: the raw log the replayed runtime writes must hold the same prompts, updates and
 * results in the same order as the recorded one. Only then is what it shows compared with the record.
 * Where the two differ is the reading (the exhaustive world's variants), not a failure of this test.
 *
 * Paired recordings are real sessions, kept out of the repo: RV_PAIR_DIR=<dir>/<harness>-<cell>/{acp-raw.json,records/*.jsonl}.
 * Output: .report/entry-live-<cell>.json.
 */
import '../../../../session-core/vitest.setup';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { TranscriptTurn } from '@session-chat/model';
import { decodeV2SessionUpdate, type SessionPromptReceipt } from '@gugu/session-core/acp';
import { createSessionTimeline } from '../../../../session-core/src/session-record/timeline';
import { decodeRecord, handFedSource, timelineOptions, type Harness } from '../../../../session-core/tooling/render-verify/record-ops';
import { makeAcpHarness, makeStartInput } from '../../../../session-runtime/src/acp-agents/acp-test-support';
import { AcpRuntime } from '../../../../session-runtime/src/acp-agents/runtime/runtime';
import { provider as claude } from '../../../../session-plugins/src/agents/impl/claude';
import { provider as codex } from '../../../../session-plugins/src/agents/impl/codex';
import { provenance } from './provenance';
import { factsOf, shapeOf, type Shape } from './entry-shape';

const DIR = process.env.RV_PAIR_DIR;
const SESSION = 'rv-entry-live';
/** Each family's own declared settings channels: the runtime starts a session through them. */
const DECLARED = { claude, codex } as const;

type RawEvent = { kind: string; update?: { sessionUpdate?: string; messageId?: string }; content?: { text?: string }[];
  stopReason?: string | null; response?: { modes?: unknown; configOptions?: unknown } | null };
type RawLog = { meta: { acpSessionId: string }; events: { seq: number; event: RawEvent }[] };

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

/** What a raw log says happened at the agent boundary, in order: the replay's own log must say the same. */
function boundary(log: RawLog): string[] {
  return log.events.flatMap(({ event }): string[] => {
    if (event.kind === 'prompt') return [`prompt ${(event.content ?? []).map((part) => part.text ?? '').join('')}`];
    if (event.kind === 'prompt_result') return [`prompt_result ${event.stopReason ?? 'error'}`];
    if (event.kind === 'session_update') return [`update ${event.update?.sessionUpdate}`];
    return [];
  });
}

/** The recorded session played back: each prompt sent through the runtime, each update handed to it as the agent's. */
async function replay(harness: Harness, log: RawLog) {
  const acp = log.meta.acpSessionId;
  const acpCapability = DECLARED[harness as keyof typeof DECLARED].capabilities.acp;
  const h = makeAcpHarness({ providerId: harness, nativeState: true,
    ...(acpCapability.kind === 'supported' && acpCapability.liveSettings ? { liveSettings: acpCapability.liveSettings } : {}) });
  const runtime = new AcpRuntime(h.deps);
  const created = log.events.find(({ event }) => event.kind === 'session_new')?.event.response;
  h.agent.newSession.mockResolvedValue({ sessionId: acp, ...(created?.modes ? { modes: created.modes } : {}),
    ...(created?.configOptions ? { configOptions: created.configOptions } : {}) });
  // Settings the runtime asks for at start are answered as the agent answered them.
  const settings = log.events.filter(({ event }) => event.kind === 'session_config_option_response').map(({ event }) => event.response ?? {});
  h.agent.setSessionConfigOption.mockImplementation(async () => settings.shift() ?? {});
  const receipts: PromiseWithResolvers<SessionPromptReceipt>[] = [];
  h.agent.prompt.mockImplementation(() => { const receipt = Promise.withResolvers<SessionPromptReceipt>(); receipts.push(receipt); return receipt.promise; });
  h.agent.extMethod.mockImplementation(async (method: string) => (method === '_session/steering' ? { outcome: 'injected' } : { stopped: true }));
  try {
    const started = await runtime.startSession(makeStartInput({ sessionId: SESSION, providerId: harness }));
    if (!started.success) throw new Error(`replay: the session did not start: ${JSON.stringify(started.error)}`);
    let sent = 0;
    for (const { seq, event } of log.events) {
      if (event.kind === 'prompt') {
        const text = (event.content ?? []).map((part) => part.text ?? '').join('');
        const out = runtime.promptDetached(SESSION, { text, origin: 'manual', clientMessageId: `rv-client-${sent++}` }, { steerIfBusy: true });
        if (!out.success) throw new Error(`replay: prompt at seq ${seq} was refused: ${JSON.stringify(out.error)}`);
        void out.data.admission.catch(() => undefined);
      } else if (event.kind === 'session_update') {
        await h.client().sessionEvent({ sessionId: acp, event: decodeV2SessionUpdate(event.update), trace: event.update } as never);
        // The native receipt names the message the agent just echoed.
        if (event.update?.sessionUpdate === 'user_message') {
          receipts.shift()?.resolve({ status: 'accepted', requestId: `rv-request-${seq}`, messageId: event.update.messageId } as SessionPromptReceipt);
        }
      } else continue;
      await flush();
    }
    const history = runtime.getHistory(SESSION);
    if (!history.success) throw new Error('replay: no history');
    const written = runtime.exportRawAcpLog(SESSION);
    if (!written.success) throw new Error('replay: no raw log');
    return { turns: history.data.turns as unknown as TranscriptTurn[], written: JSON.parse(written.data) as RawLog };
  } finally {
    await runtime.dispose();
  }
}

async function recorded(harness: Harness, path: string, name: string) {
  const record = await decodeRecord(harness, path, name);
  const timeline = await createSessionTimeline(handFedSource(record.locator, record.ops).source, timelineOptions(harness));
  const turns = timeline.getSnapshot({ limit: 500 }).turns as unknown as TranscriptTurn[];
  timeline.dispose();
  return turns;
}

/** A turn as the two sides are compared on: what stands in which order, thinking aside (a record may keep none). */
function order(items: readonly Shape[]): string {
  const kinds = items.filter((s) => s.kind !== 'thinking').map((s) => (s.kind === 'tool' ? `tool:${s.id}` : s.kind));
  return kinds.filter((kind, i) => !(kind === 'words' && kinds[i - 1] === 'words')).join(' ');
}

describe.skipIf(!DIR)('render-verify entry layer: live side against the record', () => {
  const code = DIR ? provenance() : undefined;
  const cells = DIR && existsSync(DIR) ? readdirSync(DIR).filter((cell) => existsSync(join(DIR, cell, 'acp-raw.json'))) : [];
  for (const cell of cells) {
    const harness = cell.split('-')[0] as Harness;
    it(cell, async () => {
      const log = JSON.parse(readFileSync(join(DIR!, cell, 'acp-raw.json'), 'utf8')) as RawLog;
      const live = await replay(harness, log);
      const records = readdirSync(join(DIR!, cell, 'records')).filter((file) => file.endsWith('.jsonl'));
      expect(records, 'one native record per cell').toHaveLength(1);
      const record = await recorded(harness, join(DIR!, cell, 'records', records[0]!), records[0]!);
      const lay = (turns: readonly TranscriptTurn[]) => turns.map((turn) => {
        const items = shapeOf(turn);
        return { turn: turn.id, outcome: turn.outcome?.kind ?? null, order: order(items), facts: factsOf(items), items };
      });
      const sides = { live: lay(live.turns), record: lay(record) };
      const differences: string[] = [];
      if (sides.live.length !== sides.record.length) differences.push(`turns: live ${sides.live.length}, record ${sides.record.length}`);
      for (let i = 0; i < Math.min(sides.live.length, sides.record.length); i++) {
        const [a, b] = [sides.live[i]!, sides.record[i]!];
        if (a.order !== b.order) differences.push(`turn ${i} order: live [${a.order}] record [${b.order}]`);
        if (a.outcome !== b.outcome) differences.push(`turn ${i} outcome: live ${a.outcome} record ${b.outcome}`);
        if (JSON.stringify(a.facts) !== JSON.stringify(b.facts)) differences.push(`turn ${i} facts: live ${JSON.stringify(a.facts)} record ${JSON.stringify(b.facts)}`);
      }
      const [want, got] = [boundary(log), boundary(live.written)];
      const firstOff = want.findIndex((line, i) => line !== got[i]);
      mkdirSync('.report', { recursive: true });
      writeFileSync(`.report/entry-live-${cell}.json`, JSON.stringify({ code: code?.line, cell, harness,
        replay: { recorded: want.length, replayed: got.length, firstOff: firstOff < 0 ? null : { at: firstOff, recorded: want[firstOff], replayed: got[firstOff] ?? null } },
        differences, ...sides }, null, 2));
      // The replay took the recorded session's own path, or what it shows says nothing about that session.
      expect(got).toEqual(want);
      expect(live.turns.length).toBeGreaterThan(0);
    });
  }
});
