import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionpageSessionEvent, SessionpageRecordStatusEvent } from '@gugu/session-core/session-record/contract';

const host = vi.hoisted(() => ({ snapshot: vi.fn(), subscribe: vi.fn(), unsubscribe: vi.fn(), listeners: new Map<string, (event: unknown) => void>() }));
vi.mock('@renderer/lib/ipc', () => ({
  rpcOn: () => ({ sessionTimeline: { sessionSnapshot: host.snapshot, sessionSubscribe: host.subscribe, sessionUnsubscribe: host.unsubscribe } }),
  onMachineEvent: (_: unknown, channel: { name: string }, receive: (event: unknown) => void) => {
    host.listeners.set(channel.name, receive);
    return () => host.listeners.delete(channel.name);
  },
}));
const { AcpTimelineFeed } = await import('./acp-timeline-feed');
const { LOAD_RETRY_DELAYS_MS } = await import('@/components/session-watch/record-wait');
const snapshot = { cursor: { epoch: 'e1', seq: 1 }, turns: [], settlements: [], hasOlder: false };
function push(event: SessionpageSessionEvent | SessionpageRecordStatusEvent) {
  const name = 'result' in event ? 'session-timeline:push' : 'session-record:status';
  host.listeners.get(`${name}.${event.subscriptionId}`)?.(event);
}
function pushGap(subscriptionId: string) {
  push({ subscriptionId, result: {
    ok: true,
    batch: { from: 2, cursor: { epoch: 'e1', seq: 3 }, turns: [], removedTurnIds: [], settlements: [] },
  } });
}
describe('local session history', () => {
  it('recovers an old unknown location on the resume observation, without a retry clock', async () => {
    host.subscribe.mockResolvedValueOnce({ ok: false, error: { code: 'record_not_found', message: 'native record not found' } });
    const changed = vi.fn();
    const locationReady = vi.fn();
    const feed = new AcpTimelineFeed('S', changed, vi.fn(), () => true, locationReady);
    await expect(feed.open()).rejects.toMatchObject({ code: 'record_not_found' });
    expect(vi.getTimerCount()).toBe(0);
    host.subscribe.mockImplementationOnce(async input => {
      push({ subscriptionId: input.subscriptionId, result: { ok: false, reset: 'epoch_changed', snapshot } });
      return { ok: true, value: { subscriptionId: input.subscriptionId } };
    });
    host.listeners.get('session:changed')?.({ sessionId: 'S', changes: { nativeRecordPath: true } });
    await vi.waitFor(() => expect(feed.opened).toBe(true));
    expect(host.subscribe).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(locationReady).toHaveBeenCalledOnce());
    expect(host.snapshot).not.toHaveBeenCalled();
    feed.close();
    expect(host.listeners.size).toBe(0);
  });
  beforeEach(() => {
    vi.useFakeTimers();
    host.listeners.clear();
    host.snapshot.mockReset();
    host.unsubscribe.mockReset().mockResolvedValue(undefined);
    host.subscribe.mockReset().mockResolvedValue({ ok: true, value: { subscriptionId: 'sub' } });
  });
  afterEach(() => vi.useRealTimers());
  it('subscribes before reading, accepts a snapshot before the acknowledgement, and never starts a retry clock', async () => {
    host.subscribe.mockImplementation(async (input) => {
      push({ subscriptionId: input.subscriptionId, result: { ok: false, reset: 'epoch_changed', snapshot } });
      return { ok: true, value: { subscriptionId: input.subscriptionId } };
    });
    const feed = new AcpTimelineFeed('S', vi.fn(), vi.fn(), () => true);
    await feed.open();
    expect(feed.opened).toBe(true);
    expect(host.snapshot).not.toHaveBeenCalled();
    expect(host.subscribe).toHaveBeenCalledWith(expect.objectContaining({ cursor: null, recordEvents: true }));
    expect(vi.getTimerCount()).toBe(0);
    feed.close();
  });
  it('stays subscribed, asking for nothing again, until the host pushes the first snapshot', async () => {
    const feed = new AcpTimelineFeed('S', vi.fn(), vi.fn(), () => true);
    const opening = feed.open();
    const id = host.subscribe.mock.calls[0][0].subscriptionId;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(feed.opened).toBe(false);
    expect(host.subscribe).toHaveBeenCalledOnce();
    push({ subscriptionId: id, result: { ok: false, reset: 'epoch_changed', snapshot } });
    await opening;
    expect(feed.opened).toBe(true);
    expect(host.snapshot).not.toHaveBeenCalled();
    feed.close();
  });
  it('exposes a missing record without another read, retaining only the native-location listener', async () => {
    const feed = new AcpTimelineFeed('S', vi.fn(), vi.fn(), () => true);
    const opening = feed.open();
    const failed = expect(opening).rejects.toMatchObject({ code: 'record_not_found' });
    push({ subscriptionId: host.subscribe.mock.calls[0][0].subscriptionId, error: { code: 'record_not_found', message: '记录没出现' } });
    await failed;
    expect(host.subscribe).toHaveBeenCalledOnce();
    expect(host.snapshot).not.toHaveBeenCalled();
    expect([...host.listeners.keys()]).toEqual(['session:changed']);
    expect(vi.getTimerCount()).toBe(0);
    feed.close();
    expect(host.listeners.size).toBe(0);
  });
  it('close settles an outstanding open and ignores a late snapshot', async () => {
    const feed = new AcpTimelineFeed('S', vi.fn(), vi.fn(), () => true);
    const opening = feed.open();
    const id = host.subscribe.mock.calls[0][0].subscriptionId;
    feed.close();
    await opening;
    push({ subscriptionId: id, result: { ok: false, reset: 'epoch_changed', snapshot } });
    expect(feed.opened).toBe(false);
    expect(host.listeners.size).toBe(0);
    expect(host.unsubscribe).toHaveBeenCalledWith({ subscriptionId: id });
  });
  it('reopens on a gap through the Codex readiness subscription', async () => {
    host.subscribe.mockImplementationOnce(async (input) => {
      push({ subscriptionId: input.subscriptionId, result: { ok: false, reset: 'epoch_changed', snapshot } });
      return { ok: true, value: { subscriptionId: input.subscriptionId } };
    });
    const feed = new AcpTimelineFeed('S', vi.fn(), vi.fn(), () => true);
    await feed.open();
    const firstId = host.subscribe.mock.calls[0][0].subscriptionId;
    pushGap(firstId);

    expect(host.unsubscribe).toHaveBeenCalledWith({ subscriptionId: firstId });
    expect(host.subscribe).toHaveBeenCalledTimes(2);
    const next = host.subscribe.mock.calls[1][0];
    expect(next).toMatchObject({ cursor: null, recordEvents: true });
    expect(next.subscriptionId).not.toBe(firstId);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(feed.state.cursor).toEqual(snapshot.cursor);
    expect(host.snapshot).not.toHaveBeenCalled();
    expect(host.subscribe).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);

    const recovered = { ...snapshot, cursor: { epoch: 'e1', seq: 3 } };
    push({ subscriptionId: next.subscriptionId, result: { ok: false, reset: 'epoch_changed', snapshot: recovered } });
    expect(feed.state.cursor).toEqual(recovered.cursor);
    feed.close();
  });
  it('recovers and resubscribes when the replacement snapshot fails once', async () => {
    const replacement = { ...snapshot, cursor: { epoch: 'native', seq: 2 } };
    const snapshotFault = { ok: false, error: { code: 'record_unreadable', message: 'temporary read failure' } };
    host.snapshot.mockResolvedValueOnce({ ok: true, value: snapshot })
      .mockResolvedValueOnce(snapshotFault)
      .mockResolvedValueOnce({ ok: true, value: replacement });
    const failed = vi.fn();
    const feed = new AcpTimelineFeed('S', vi.fn(), failed);
    await feed.open();
    pushGap(host.subscribe.mock.calls[0][0].subscriptionId);
    await vi.advanceTimersByTimeAsync(0);
    expect(feed.state.cursor).toEqual(snapshot.cursor);

    await vi.advanceTimersByTimeAsync(LOAD_RETRY_DELAYS_MS[0]!);
    expect(feed.state.cursor).toEqual(replacement.cursor);
    expect(host.snapshot).toHaveBeenCalledTimes(3);
    expect(host.subscribe).toHaveBeenCalledTimes(2);
    expect(host.subscribe.mock.lastCall?.[0]).toMatchObject({ cursor: replacement.cursor });
    expect(failed).not.toHaveBeenCalled();
    feed.close();
  });
  it('a record not written yet: reads the stand-in, then takes the record the host pushes on the subscription, with no clock', async () => {
    // The host answers with the stand-in (@@@record-arrival) and pushes the record, reset and whole, the moment it is written.
    const standIn = { cursor: { epoch: 'stand-in:S', seq: 0 }, turns: [], settlements: [], hasOlder: false };
    host.snapshot.mockResolvedValueOnce({ ok: true, value: standIn });
    const feed = new AcpTimelineFeed('S', vi.fn(), vi.fn());
    await feed.open();
    expect(feed.state.cursor).toEqual(standIn.cursor);
    expect(vi.getTimerCount(), 'no clock waits for the record').toBe(0);
    push({ subscriptionId: host.subscribe.mock.calls[0][0].subscriptionId, result: { ok: false, reset: 'epoch_changed', snapshot } });
    expect(feed.state.cursor).toEqual(snapshot.cursor);
    expect(host.snapshot).toHaveBeenCalledOnce();
    feed.close();
  });
  it('a record that never came (or whose watch failed) is the page error the host reports, and a read never retries it', async () => {
    host.snapshot.mockResolvedValueOnce({ ok: true, value: { cursor: { epoch: 'stand-in:S', seq: 0 }, turns: [], settlements: [], hasOlder: false } });
    const failed = vi.fn();
    const feed = new AcpTimelineFeed('S', vi.fn(), failed);
    await feed.open();
    push({ subscriptionId: host.subscribe.mock.calls[0][0].subscriptionId, error: { code: 'record_watch_failed', message: 'watch failed' } });
    expect(failed).toHaveBeenCalledWith(expect.objectContaining({ code: 'record_watch_failed' }));
    feed.close();

    host.snapshot.mockResolvedValueOnce({ ok: false, error: { code: 'record_not_found', message: 'gone' } });
    const again = new AcpTimelineFeed('S', vi.fn(), vi.fn());
    await expect(again.open()).rejects.toMatchObject({ code: 'record_not_found' });
    expect(vi.getTimerCount()).toBe(0);
    again.close();
  });
  it('keeps the ordinary snapshot path for other providers', async () => {
    host.snapshot.mockResolvedValue({ ok: true, value: snapshot });
    const feed = new AcpTimelineFeed('S', vi.fn(), vi.fn());
    await feed.open();
    expect(host.snapshot).toHaveBeenCalledOnce();
    expect(host.subscribe.mock.calls[0][0].recordEvents).toBeUndefined();
    feed.close();
  });
});
