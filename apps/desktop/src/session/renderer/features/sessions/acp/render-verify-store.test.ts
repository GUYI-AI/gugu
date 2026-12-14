// @vitest-environment jsdom
/**
 * Render-verify, store layer: the exhaustive world's events (packages/session-chat-ui/src/tests/render-verify/exhaustive-world.ts)
 * fed to the real session store (AcpChatStore) through the three doors it reads — the host's timeline
 * (`sessionTimeline.*`, acp-chat-store.test-host), the host's queue (`sessionLifeView`), the sender's outbox
 * (`queuedSessionInputs`) — and the page drawn from what the store then holds (`store.chatState`) through the same chain
 * as the world's own page (`pageOf`). The world's page starts at `projectSessionPendingDeliveries`; the product starts
 * here, so what the store does on its own (the sender's copy, a failed life, rows drawn as their turns) is judged too.
 * Output: .report/store-<family>.json. Report-only.
 */
import { observable, runInAction } from 'mobx';
import { mkdirSync, writeFileSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';
import type { LifeView } from '@/session/shared/core/sessions/session-life';
import type { SessionInput } from '@/lib/session/sessionInput';
import { host, installAcpChatStoreHost } from './acp-chat-store.test-host';
import type { Letter, Seen, Variant } from '../../../../../../../../packages/session-chat-ui/src/tests/render-verify/exhaustive-world';

const doors = vi.hoisted(() => ({ life: null as null | { get(): unknown; set(v: unknown): void }, sender: [] as unknown[], listeners: new Set<() => void>() }));
vi.mock('@renderer/lib/acp/runtime-client', () => ({ getAcpRuntimeClient: async () => ({}) }));
vi.mock('../stores/session-life-views', async (importOriginal) => {
  const { observable: box } = await import('mobx');
  doors.life = box.box<unknown>(null, { deep: false });
  return { ...await importOriginal<typeof import('../stores/session-life-views')>(), sessionLifeView: () => doors.life!.get() };
});
vi.mock('@/lib/outbox/kinds/sessionInput', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/outbox/kinds/sessionInput')>(),
  queuedSessionInputs: () => doors.sender,
  subscribeSessionInputs: (listener: () => void) => { doors.listeners.add(listener); return () => doors.listeners.delete(listener); },
}));

installAcpChatStoreHost();
const { AcpChatStore } = await import('./acp-chat-store');
await import('@renderer/lib/stores/app-state');
const { provenance } = await import('../../../../../../../../packages/session-chat-ui/src/tests/render-verify/provenance');
const { approvals, FAMILIES, interleavings, judge, pageOf, sends, stages, World } = await import('../../../../../../../../packages/session-chat-ui/src/tests/render-verify/exhaustive-world');

// The in-memory host only needs to let pending work finish between steps, not wait for real time.
const settle = async () => { for (let i = 0; i < 3; i += 1) await setImmediate(); };

/** The host's view after a step: the world's queue; a failed turn (Z) is a failed life whose process exited. */
function lifeOf(world: InstanceType<typeof World>, version: number): LifeView {
  const view = world.hostView() as unknown as LifeView;
  const failed = world.ending === 'turn_failed';
  return { ...view, version, kind: failed ? 'failed' : 'ready', ...(failed ? { processExited: true, lastExit: 'SIGKILL' } : {}) };
}

/** The sender's outbox: my message while it is on its way (S), until the host holds it. */
function senderOf(world: InstanceType<typeof World>, sessionId: string): SessionInput[] {
  return world.mine === 'sending' ? [{ id: 'm1', accountId: 'rv', deviceId: null, sessionId, text: 'and check the flaky one too', createdAt: world.sentAt, queued: false }] : [];
}

async function play(familyName: string, variant: Variant, path: Letter[]) {
  const world = new World(variant);
  await world.start();
  const store = new AcpChatStore(`rv-store-${Math.random().toString(36).slice(2)}`, 'proj-rv');
  const sessionState = observable.box({ lifecycle: 'working', activeTurnId: null as string | null, pendingPermissions: [] as unknown[], queuedPrompts: [] as unknown[] }, { deep: false });
  let version = 0;
  const push = async () => {
    const turns = await world.timelineTurns();
    const running = world.parser.activeTurn?.id ?? null;
    const failed = world.ending === 'turn_failed';
    host.show(turns, { lifecycle: running ? 'working' : failed ? 'lost' : 'ready', activeTurnId: running, generating: !!running, backgroundCommandTaskIds: [], backgroundAgentCount: 0 } as never);
    version += 1;
    runInAction(() => {
      doors.life!.set(lifeOf(world, version));
      sessionState.set({ lifecycle: running ? 'working' : failed ? 'lost' : 'ready', activeTurnId: running, pendingPermissions: [], queuedPrompts: [] });
    });
    doors.sender = senderOf(world, store.runtimeSessionId);
    for (const listener of doors.listeners) listener();
    await settle();
  };
  await push();
  // As the page opens a session: the host's queue and the sender's outbox are watched from here (`bootstrap`).
  store.bootstrap();
  await settle();
  runInAction(() => { store.session = { sessionState: { current: () => sessionState.get() } } as never; });
  await push();
  const page = (): Seen[] => {
    const t = store.chatState.transcript.state;
    const s = store.chatState.session.state;
    return pageOf([...t.committedTurns] as never, (t.activeTurnSnapshot ?? null) as never, (s.pendingPrompt ?? null) as never, s.pendingMessages as never, new WeakMap(), world.asking);
  };
  const steps: { letter: string; page: string[]; findings: string[] }[] = [];
  let before: Seen[] | null = page();
  const insertedAt = new Map<string, number>();
  for (const [step, letter] of path.entries()) {
    world.apply(letter);
    await push();
    const now = page();
    for (const s of now) if ((s.stage || s.insert) && !insertedAt.has(s.id)) insertedAt.set(s.id, step);
    const done = path.slice(0, step + 1);
    const found = [...judge(before, now, insertedAt, step), ...stages(now, world.rewound ? 'none' : world.mine, world.receipted, world.mine_ids()), ...approvals(now, done), ...sends(now, done)]
      .filter((f) => !(letter === 'B' && f.rule.startsWith('R7')));
    steps.push({ letter, page: now.map((s) => `${s.id}${s.stage ? `:${s.stage}` : ''}${s.paragraph ? `@${s.open ? 'open' : 'closed'}` : ''}`), findings: found.map((f) => `${f.rule}: ${f.detail}`) });
    before = now;
  }
  runInAction(() => { (store as unknown as { session: unknown }).session = null; });
  store.dispose();
  world.timeline.dispose();
  return { family: familyName, variant, string: path.join(' '), steps };
}

// How many strings a family plays at most. The check is for changes to how a conversation is drawn: on a pull request
// setup-community (@@@render-verify-store) sets 0 (skipped) when the change touches none of that, a small sample when it
// does. Everywhere else it runs whole: about four minutes, most of it in one family.
const STORE_CAP = Number(process.env.RV_STORE_CAP ?? 1000);

/** Findings are kept apart by the record's and the host's shape, as in the state layer. */
const shapeOf = (v: Variant) => (v.recordInsertsNextTurn ? ' [record: inserts as the next turn]' : v.recordAnswerFirst ? ' [record: answer first]' : '');

describe.skipIf(STORE_CAP === 0)('render-verify: the session store between the host and the page', () => {
  for (const family of FAMILIES) {
    it(family.name, { timeout: 900_000 }, async () => {
      const all = interleavings(family.lanes).filter(family.legal).map((p) => [...p, ...family.tail]);
      // A string through the real store costs ~0.2 s: a family of more than STORE_CAP strings is sampled evenly (the
      // report says so); the state layer still runs it whole.
      const every = Math.ceil(all.length / STORE_CAP);
      const paths = all.filter((_, i) => i % every === 0);
      // The record names the turn (a prompt with a receipt: every run in the product, dc28 12-08).
      const variants = family.variants.filter((v) => v.recordNamesTurn);
      const byRule = new Map<string, { count: number; shortest: string; detail: string }>();
      const started = performance.now();
      let runs = 0;
      for (const variant of variants) {
        for (const path of paths) {
          const run = await play(family.name, variant, path);
          runs += 1;
          for (const [i, step] of run.steps.entries()) for (const f of step.findings) {
            const key = `${f.slice(0, f.indexOf(':'))}${shapeOf(variant)}`;
            const string = path.slice(0, i + 1).join(' ');
            const seen = byRule.get(key);
            if (!seen || string.length < seen.shortest.length) byRule.set(key, { count: (seen?.count ?? 0) + 1, shortest: string, detail: f });
            else seen.count += 1;
          }
        }
      }
      mkdirSync('.report', { recursive: true });
      writeFileSync(`.report/store-${family.name.replace(/\W+/g, '-')}.json`, JSON.stringify({ provenance: provenance().line, family: family.name, runs, sampled: every > 1 ? `every ${every}th of ${all.length} strings` : null, ms: Math.round(performance.now() - started), byRule: Object.fromEntries(byRule) }, null, 2));
      expect(runs).toBeGreaterThan(0);
    });
  }
});
