// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const events = vi.hoisted(() => new Map<string, (event: unknown) => void>());
const host = vi.hoisted(() => ({ snapshot: vi.fn(), subscribe: vi.fn(), unsubscribe: vi.fn() }));
vi.mock('@renderer/lib/ipc', () => ({
  rpcOn: () => ({ sessionTimeline: {
    sessionSnapshot: host.snapshot, sessionSubscribe: host.subscribe, sessionUnsubscribe: host.unsubscribe,
    sessionAfter: vi.fn(), sessionOlder: vi.fn(),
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
const { writeCachedTimeline } = await import('@/components/session-watch/timeline-cache');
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
    writeCachedTimeline({ deviceId: 'machine', sessionId }, { ...emptyAgentWatchTimeline(), cursor });
    let channel = '';
    host.subscribe.mockImplementation(async ({ subscriptionId }: { subscriptionId: string }) => {
      channel = `${sessionpageSessionTimelineChannel.name}.${subscriptionId}`;
      return { ok: true, value: { subscriptionId, current } };
    });
    const changed = vi.fn();
    const feed = new TimelineFeed(sessionId, 'machine', changed, vi.fn());
    const reset = () => events.get(channel)!({ result: { ok: false, reset: 'epoch_changed', snapshot: {
      cursor: { epoch: 'new', seq: 0 }, turns: [], settlements: [], hasOlder: false,
    } } });
    return { feed, changed, reset };
  }

  it('waits for the reset when the acknowledgement came first, even on an empty cached timeline', async () => {
    const { feed, changed, reset } = cached('reset', false);
    const opening = feed.open();
    await vi.waitFor(() => expect(host.subscribe).toHaveBeenCalled());
    await Promise.resolve();
    expect(changed).not.toHaveBeenCalled();
    reset();
    await opening;
    expect(changed).toHaveBeenCalledOnce();
    expect(feed.state.cursor?.epoch).toBe('new');
    feed.close();
  });

  it('uses a confirmed copy without a push, and an offline copy without an answer', async () => {
    const { feed, changed } = cached('same', true);
    await feed.open();
    expect(changed).toHaveBeenCalledOnce();
    feed.close();

    setLink('closed');
    const away = cached('offline', false);
    host.subscribe.mockReturnValueOnce(new Promise(() => {}));
    const opening = away.feed.open();
    expect(away.changed).toHaveBeenCalledOnce();
    await opening;
    away.feed.close();
    setLink('open');
  });

  it('shows a slow link’s copy within the budget, continues to follow it and cancels a pending open', async () => {
    vi.useFakeTimers();
    try {
      const { feed, changed, reset } = cached('late', false);
      const opening = feed.open();
      await vi.advanceTimersByTimeAsync(400);
      await opening;
      expect(changed).toHaveBeenCalledOnce();
      reset();
      expect(feed.state.cursor?.epoch).toBe('new');
      feed.close();

      const cancelled = cached('closed', false);
      const abandoned = cancelled.feed.open();
      cancelled.feed.close();
      await abandoned;
      await vi.advanceTimersByTimeAsync(500);
      expect(cancelled.changed).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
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
