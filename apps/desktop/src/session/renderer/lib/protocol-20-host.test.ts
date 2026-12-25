import { beforeEach, expect, it, vi } from 'vitest';
import { finishOnProtocol20Host, noteHostProtocol } from './protocol-20-host';
import { SESSIONPAGE_SESSION_RELOAD_CHANNEL } from '@/session/shared/core/agents/session-reload';

const sent = vi.hoisted(() => [] as unknown[]);
vi.mock('@/lib/outbox/kinds/sessionInput', () => ({ enqueueSessionInput: async (input: unknown) => { sent.push(input); } }));
beforeEach(() => { sent.length = 0; });

function host(outcome?: string) {
  const started: unknown[] = [];
  return { started, rpc: {
    sessions: { lifeStart: vi.fn(async (...a: unknown[]) => { started.push(a); }) },
    sessionTimeline: {
      sessionAfter: async () => ({ ok: true, value: { ok: false, reset: 'epoch_changed', snapshot: { turns: [{ referenceId: 'r1', ...(outcome ? { outcome: { kind: outcome } } : {}) }] } } }),
    } } as never };
}
const reload = (h: ReturnType<typeof host>, answer: unknown, device = 'old') => finishOnProtocol20Host(device, h.rpc, SESSIONPAGE_SESSION_RELOAD_CHANNEL,
  [{ sessionId: 's', continueWith: { text: 'go on', messageId: 'm1', turnReferenceId: 'r1' } }], answer);
noteHostProtocol('old', 20); noteHostProtocol('new', 21);

it('says nothing when the reply had finished', async () => { const h = host('done'); await reload(h, { ok: true }); expect(sent).toEqual([]); });
it('continues an interrupted reply, by its fixed id', async () => { const h = host('cancelled'); await reload(h, { ok: true }); expect(sent).toEqual([{ deviceId: 'old', sessionId: 's', text: 'go on', id: 'm1', queued: false }]); });
it('known limit: a reply that finished but whose end was never recorded is continued', async () => { const h = host(); await reload(h, { ok: true }); expect(sent).toHaveLength(1); });
it('starts a session that only recorded the choice', async () => { const h = host(); await reload(h, { ok: true, notStarted: true }); expect(h.started).toEqual([['s', 'retry']]); expect(sent).toEqual([]); });
it('leaves a protocol 21 host alone', async () => { const h = host('cancelled'); await reload(h, { ok: true, notStarted: true }, 'new'); expect([sent, h.started]).toEqual([[], []]); });
it('starts after a new engine session', async () => { const h = host(); await finishOnProtocol20Host('old', h.rpc, 'sessions.restartSession', ['p', 's'], undefined); expect(h.started).toEqual([['s', 'retry']]); });
