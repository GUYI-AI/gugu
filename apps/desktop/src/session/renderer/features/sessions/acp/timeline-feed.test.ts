// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const events = vi.hoisted(() => new Map<string, (event: unknown) => void>());
const host = vi.hoisted(() => ({ snapshot: vi.fn(), after: vi.fn(), subscribe: vi.fn(), unsubscribe: vi.fn() }));
vi.mock('@renderer/lib/ipc', () => ({
  rpcOn: () => ({ sessionTimeline: {
    sessionSnapshot: host.snapshot, sessionSubscribe: host.subscribe, sessionUnsubscribe: host.unsubscribe,
    sessionAfter: host.after, sessionOlder: vi.fn(),
  } }),
  onMachineEvent: (_machine: string, channel: { name: string }, receive: (event: unknown) => void) => {
    events.set(channel.name, receive);
    return () => events.delete(channel.name);
  },
}));
// The line to that machine as machine-clients tells it: a handoff (`switching`) reads as open, and the window it ends
// on counts as a reconnect.
const link = vi.hoisted(() => ({ state: 'open', listeners: new Set<() => void>() }));
vi.mock('@renderer/lib/machine-clients', () => {
  const subscribeMachineLink = (_device: string, listener: () => void) => {
    link.listeners.add(listener);
    return () => link.listeners.delete(listener);
  };
  return {
    machineLinkState: () => (link.state === 'switching' ? 'open' : link.state),
    subscribeMachineLink,
    onMachineReconnected: (device: string, reconnected: () => void) => {
      let open = link.state === 'open';
      return subscribeMachineLink(device, () => {
        const now = link.state === 'open';
        if (now && !open) reconnected();
        open = now;
      });
    },
  };
});
const { syncingCachedTimeline, timelineLabelCommitted } = await import('@/components/session-watch/session-stream');
const { sessionStreams, writeCachedTimeline } = await import('@/components/session-watch/timeline-cache');
const { emptyAgentWatchTimeline } = await import('@/components/session-watch/agent-watch-store');
const { sessionpageSessionTimelineChannel } = await import('@/session/shared/core/session-timeline/sessionTimelineEvents');
const { TimelineFeed } = await import('./timeline-feed');

function setLink(state: string) {
  link.state = state;
  for (const listener of [...link.listeners]) listener();
}

describe('the history of a session on another machine', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    host.unsubscribe.mockResolvedValue(undefined);
  });

  function cached(sessionId: string, current: boolean) {
    const cursor = { epoch: 'old', seq: 1 };
    writeCachedTimeline({ deviceId: 'machine', sessionId }, { ...emptyAgentWatchTimeline(), cursor, turns: [{ id: 'saved', seq: 0, initiator: 'user', items: [] }] });
    let channel = '';
    host.subscribe.mockImplementation(async ({ subscriptionId }: { subscriptionId: string }) => {
      channel = `${sessionpageSessionTimelineChannel.name}.${subscriptionId}`;
      return { ok: true, value: { subscriptionId, current } };
    });
    const changed = vi.fn(), failed = vi.fn();
    const feed = new TimelineFeed(sessionId, 'machine', changed, failed);
    const reset = () => events.get(channel)!({ result: { ok: false, reset: 'epoch_changed', snapshot: {
      cursor: { epoch: 'new', seq: 0 }, turns: [], settlements: [], hasOlder: false,
    } } });
    const syncing = () => syncingCachedTimeline({ deviceId: 'machine', sessionId }, sessionStreams.get());
    return { feed, changed, failed, reset, syncing };
  }

  it('shows the cached turn immediately and keeps syncing through an acknowledgement ahead of its reset', async () => {
    const { feed, changed, reset, syncing } = cached('reset', false);
    const opening = feed.open();
    expect(changed).toHaveBeenCalledOnce();
    expect(feed.state.turns[0]?.id).toBe('saved');
    await opening;
    await vi.waitFor(() => expect(Object.values(sessionStreams.get()).some(s => s?.link === 'ok')).toBe(true));
    expect(syncing()).toBe(true);
    reset();
    expect(feed.state.cursor?.epoch).toBe('new');
    expect(syncing()).toBe(false);
    feed.close();
  });

  it('logs one matching label removal after application, none on disconnect or after close', async () => {
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      for (const sessionId of ['disconnected', 'applied']) {
        const key = { deviceId: 'machine', sessionId };
        const { feed, reset } = cached(sessionId, false);
        await feed.open();
        timelineLabelCommitted(key, true);
        if (sessionId === 'disconnected') setLink('closed'); else reset();
        timelineLabelCommitted(key, false);
        feed.close();
        timelineLabelCommitted(key, false);
        setLink('open');
      }
      const samples = log.mock.calls.filter(([name]) => String(name).includes('cached timeline')).map(([, fields]) => fields);
      expect(samples).toHaveLength(2);
      expect(samples[0]).toMatchObject({ source: 'reset', hostMs: null, piecesMs: null });
      expect(samples[1]).toEqual({ round: samples[0].round, shownMs: expect.any(Number), applyToHideMs: expect.any(Number) });
      expect(JSON.stringify(samples)).not.toMatch(/machine|sessionId|subscriptionId|disconnected/);
    } finally { log.mockRestore(); }
  });

  it('counts a continuously mounted label across a failed subscription and its retry', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    const key = { deviceId: 'machine', sessionId: 'retry-label' };
    const { feed, syncing } = cached(key.sessionId, true);
    try {
      host.subscribe.mockRejectedValueOnce(new Error('not ready'));
      host.after.mockResolvedValueOnce({ ok: true, value: { ok: true, batch: {
        cursor: { epoch: 'old', seq: 1 }, from: 1, turns: [], removedTurnIds: [], settlements: [],
      } } });
      await feed.open();
      timelineLabelCommitted(key, true);
      await vi.advanceTimersByTimeAsync(599);
      expect(syncing()).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      expect(host.subscribe).toHaveBeenCalledTimes(2);
      expect(syncing()).toBe(false);
      timelineLabelCommitted(key, false);
      const samples = log.mock.calls.filter(([name]) => String(name).includes('cached timeline')).map(([, fields]) => fields);
      expect(samples).toHaveLength(2);
      expect(samples[0]).toMatchObject({ source: 'current', callToApplyMs: 0 });
      expect(samples[1]).toMatchObject({ round: samples[0].round, shownMs: 600 });
    } finally {
      feed.close();
      log.mockRestore();
      vi.useRealTimers();
    }
  });

  it('stops syncing on confirmation without a push and on disconnect without an answer', async () => {
    const same = cached('same', true);
    await same.feed.open();
    await vi.waitFor(() => expect(same.syncing()).toBe(false));
    expect(same.feed.state.turns[0]?.id).toBe('saved');
    same.feed.close();

    const slow = cached('slow', false);
    host.subscribe.mockReturnValueOnce(new Promise(() => {}));
    await slow.feed.open();
    expect(slow.feed.state.turns[0]?.id).toBe('saved');
    expect(slow.syncing()).toBe(true);
    setLink('closed');
    expect(slow.syncing()).toBe(false);
    expect(slow.feed.state.turns[0]?.id).toBe('saved');
    slow.feed.close();
    setLink('open');
  });

  it('says once that its machine does not answer, however often and in whatever words it is refused, until it is followed again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { feed, failed } = cached('refused', true);
    let refused = 0;
    host.subscribe.mockImplementation(async () => ({ ok: false, error: { code: 'subscribe_failed', message: `refused ${++refused}` } }));
    await feed.open();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(refused).toBeGreaterThan(5);
    expect(failed).toHaveBeenCalledOnce();
    feed.close();
    vi.useRealTimers();
  });

  it('subscribes again on the window a handoff ends on: the machine dropped the old window\'s subscription', async () => {
    host.snapshot.mockResolvedValue({ ok: true, value: { cursor: { epoch: 'e1', seq: 1 }, turns: [], settlements: [], hasOlder: false } });
    host.subscribe.mockImplementation(async (input: { subscriptionId: string }) => ({ ok: true, value: { subscriptionId: input.subscriptionId, current: true } }));
    const feed = new TimelineFeed('S', 'machine', vi.fn(), vi.fn());
    await feed.open();
    expect(host.subscribe).toHaveBeenCalledTimes(1);

    // The tunnel comes up after the line came back over the cloud: the window is replaced, the line never read as down.
    setLink('switching');
    setLink('open');

    await vi.waitFor(() => expect(host.subscribe).toHaveBeenCalledTimes(2));

    // A line that went down and came back still subscribes once more, not twice.
    setLink('closed');
    setLink('open');
    await vi.waitFor(() => expect(host.subscribe).toHaveBeenCalledTimes(3));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(host.subscribe).toHaveBeenCalledTimes(3);
    feed.close();
  });
});
