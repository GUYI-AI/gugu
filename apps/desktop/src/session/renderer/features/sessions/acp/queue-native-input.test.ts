import { beforeEach, expect, it, vi } from 'vitest';
import type { SessionInput } from '@/lib/sessionInput';

// A chat whose turn ended with the app (crash, force-quit) comes back stopped with its composer queue held: the idle
// observer releases only into a running session. The person's next send is what starts it again.
const held: SessionInput[] = [];
const release = vi.fn(async (_sessionId: string, _turns: unknown, _id?: string) => null);
const enqueue = vi.fn(async (target: Partial<SessionInput>): Promise<SessionInput> => {
  const input = { id: `sent-${held.length}`, accountId: 'account', createdAt: 0, ...target, sendQueue: { order: held.length } } as SessionInput;
  held.push(input);
  return input;
});
vi.mock('@/lib/outbox/kinds/sessionInput', () => ({
  enqueueSessionInput: enqueue,
  queuedSessionInputs: () => held,
  releaseQueuedSessionInput: release,
  sessionInputOutboxAvailable: () => true,
}));
vi.mock('@renderer/lib/machine-routing', () => ({ machineRegistry: { machineOf: () => null } }));
vi.mock('@renderer/lib/machine-clients', () => ({ machineLinkState: () => 'open' }));
let hold: string | null = null;
vi.mock('../stores/session-life-views', () => ({ sessionLifeView: () => ({ hold }) }));

const { sendThroughCustody } = await import('./queue-native-input');

function store(session: unknown, isWorking = false) {
  return {
    runtimeSessionId: 'session',
    session,
    affordances: { isWorking },
    chatState: {
      transcript: { state: { committedTurns: [], activeTurnSnapshot: null } },
      session: { state: { pendingPrompt: null } },
    },
  } as never;
}

beforeEach(() => {
  held.splice(0);
  held.push({ id: 'held-before-crash', accountId: 'account', deviceId: null, sessionId: 'session', text: 'ok4', createdAt: 0, queued: true, sendQueue: { order: -1 } });
  release.mockClear();
  hold = null;
});

it('a send to a stopped chat releases the head of its held queue, so the host starts it', async () => {
  await sendThroughCustody(store(null), 'ok5', []);
  expect(release).toHaveBeenCalledTimes(1);
  expect(release.mock.calls[0][2]).toBe('held-before-crash');
});

it('a send to a chat the person stopped releases the same way', async () => {
  hold = 'user-stop';
  await sendThroughCustody(store({ sessionState: { current: () => ({ lastTurnOutcome: 'none' }) } }), 'ok5', []);
  expect(release.mock.calls[0][2]).toBe('held-before-crash');
});

it('a send to a running chat that finished its turn leaves the queue to the idle observer', async () => {
  await sendThroughCustody(store({ sessionState: { current: () => ({ lastTurnOutcome: 'none' }) } }), 'ok5', []);
  expect(release).not.toHaveBeenCalled();
});

it('a send while a turn runs joins the queue behind it', async () => {
  await sendThroughCustody(store(null, true), 'ok5', []);
  expect(release).not.toHaveBeenCalled();
});
