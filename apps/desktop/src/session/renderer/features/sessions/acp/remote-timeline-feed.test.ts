// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({ snapshot: vi.fn(), subscribe: vi.fn(), unsubscribe: vi.fn() }));
vi.mock('@renderer/lib/ipc', () => ({
  rpcOn: () => ({ sessionTimeline: {
    sessionSnapshot: host.snapshot, sessionSubscribe: host.subscribe, sessionUnsubscribe: host.unsubscribe,
    sessionAfter: vi.fn(), sessionOlder: vi.fn(),
  } }),
  onMachineEvent: () => () => undefined,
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
const { RemoteTimelineFeed } = await import('./remote-timeline-feed');

function setLink(state: string) {
  link.state = state;
  for (const listener of [...link.listeners]) listener();
}

describe('the history of a session on another machine', () => {
  it('subscribes again on the window a handoff ends on: the machine dropped the old window\'s subscription', async () => {
    host.snapshot.mockResolvedValue({ ok: true, value: { cursor: { epoch: 'e1', seq: 1 }, turns: [], settlements: [], hasOlder: false } });
    host.subscribe.mockImplementation(async (input: { subscriptionId: string }) => ({ ok: true, value: { subscriptionId: input.subscriptionId } }));
    host.unsubscribe.mockResolvedValue(undefined);
    const feed = new RemoteTimelineFeed('S', 'machine', vi.fn(), vi.fn());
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
