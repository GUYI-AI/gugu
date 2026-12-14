import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Pty, PtyExitInfo } from '@main/core/pty/pty';
import type { Session } from '@shared/core/sessions/sessions';

vi.mock('@main/core/agent-hooks/agent-hook-service', () => ({ agentHookService: { setInputChannel: vi.fn() } }));
vi.mock('@main/core/agents/plugin-registry', () => ({ getPlugin: () => ({ metadata: { name: 'OpenCode' } }) }));

const { extensionInputChannels, submitThroughExtension } = await import('./extension-input');

const session = { id: 'conv-1', projectId: 'proj-1', providerId: 'opencode', title: '', lastInteractedAt: null } as Session;
let sourceSeq = 0;

function ptyDouble() {
  const exits: Array<(info: PtyExitInfo) => void> = [];
  const pty = { onExit: (handler: (info: PtyExitInfo) => void) => { exits.push(handler); } } as unknown as Pty;
  return { pty, exit: () => { for (const handler of exits) handler({ exitCode: 0, signal: undefined }); } };
}

/** One extension poll, held until it gets a frame or `release()` ends it. */
function poll(sourceId: string, nativeSession: string | null = 'ses_1') {
  const held = new AbortController();
  const frame = extensionInputChannels.poll({ sourceId, ptyId: 'pty' }, nativeSession, held.signal);
  return { frame, release: () => held.abort() };
}

describe('submitThroughExtension', () => {
  let sourceId: string;
  beforeEach(() => {
    vi.useFakeTimers();
    sourceId = `source-${(sourceSeq += 1)}`;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('hands the message to the open poll and is read at the ack, with what the engine named it', async () => {
    const target = ptyDouble();
    const open = poll(sourceId);
    const before = vi.fn();
    const sent = submitThroughExtension({ pty: target.pty, session, sourceId, message: { id: 'm1', text: 'hello' }, beforeAdmission: before });
    const frame = await open.frame;
    expect(frame).toMatchObject({ id: 'm1', text: 'hello' });
    expect(before).toHaveBeenCalledOnce();
    let settled = false;
    void sent.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(10_000);
    // Handed over is not read: only the ack is.
    expect(settled).toBe(false);
    extensionInputChannels.ack({ sourceId, ptyId: 'pty' }, { key: frame!.key, ok: true, nativeId: 'msg_gugum1' });
    await expect(sent).resolves.toEqual({ status: 'accepted', messageId: 'm1', nativeReceiptId: 'msg_gugum1' });
  });

  it('answers not-ready when no poll comes within 15 s, and the next poll makes the session pull again', async () => {
    const target = ptyDouble();
    const back = vi.fn();
    extensionInputChannels.track(sourceId, back);
    const sent = submitThroughExtension({ pty: target.pty, session, sourceId, message: { id: 'm1', text: 'hello' } });
    await vi.advanceTimersByTimeAsync(15_000);
    await expect(sent).resolves.toEqual({ status: 'not-ready' });
    expect(back).not.toHaveBeenCalled();
    poll(sourceId);
    expect(back).toHaveBeenCalledOnce();
  });

  it('does not count a poll that names no session yet', async () => {
    const target = ptyDouble();
    poll(sourceId, null);
    const sent = submitThroughExtension({ pty: target.pty, session, sourceId, message: { id: 'm1', text: 'hello' } });
    await vi.advanceTimersByTimeAsync(15_000);
    await expect(sent).resolves.toEqual({ status: 'not-ready' });
  });

  it('offers a frame whose ack never came to the next poll, under the same id', async () => {
    const target = ptyDouble();
    const first = poll(sourceId);
    const sent = submitThroughExtension({ pty: target.pty, session, sourceId, message: { id: 'm1', text: 'hello' } });
    const lost = await first.frame;
    // The extension restarted before it acked: its next poll gets the same message again.
    const again = await poll(sourceId).frame;
    expect(again).toEqual(lost);
    extensionInputChannels.ack({ sourceId, ptyId: 'pty' }, { key: again!.key, ok: true, nativeId: 'msg_gugum1' });
    await expect(sent).resolves.toMatchObject({ status: 'accepted' });
  });

  it('offers a handed-out frame again, under the same id, to each next poll while it waits for its ack', async () => {
    const target = ptyDouble();
    const first = poll(sourceId);
    const sent = submitThroughExtension({ pty: target.pty, session, sourceId, message: { id: 'row-1', text: 'hello' } });
    const frame = await first.frame;
    await vi.advanceTimersByTimeAsync(10_000);
    // The plugin reconnects: the same message, under the same id, so OpenCode answers it with what it already holds.
    const again = await poll(sourceId).frame;
    expect(again).toEqual(frame);
    extensionInputChannels.ack({ sourceId, ptyId: 'pty' }, { key: again!.key, ok: true, nativeId: 'msg_gugu_row-1' });
    await expect(sent).resolves.toMatchObject({ status: 'accepted' });
  });

  it('settles a frame that gets no ack within the engine-input wait as unknown, never a refusal, and the next one goes on', async () => {
    const target = ptyDouble();
    const first = poll(sourceId);
    const stuck = submitThroughExtension({ pty: target.pty, session, sourceId, message: { id: 'row-1', text: 'one' } });
    const stuckFrame = await first.frame;
    const outcome = stuck.then(() => null, (error: unknown) => error as Error & { deliveryRejectedBeforeAdmission?: boolean });
    // Polls keep coming but no ack does (the engine hangs in its submit, or every ack is lost).
    expect(await poll(sourceId).frame).toEqual(stuckFrame);
    await vi.advanceTimersByTimeAsync(15_000);
    const error = await outcome;
    expect(error?.message).toMatch(/did not answer for this message within 15 s/);
    // Not a refusal: the session lifecycle records it as unknown and reconciles it against OpenCode's own record.
    expect(error?.deliveryRejectedBeforeAdmission).toBeUndefined();
    // It no longer holds the line: the next message is the one the next poll gets, and a late ack for it is ignored.
    const next = submitThroughExtension({ pty: target.pty, session, sourceId, message: { id: 'row-2', text: 'two' } });
    const nextFrame = await poll(sourceId).frame;
    expect(nextFrame).toMatchObject({ id: 'row-2' });
    extensionInputChannels.ack({ sourceId, ptyId: 'pty' }, { key: stuckFrame!.key, ok: true, nativeId: 'late' });
    extensionInputChannels.ack({ sourceId, ptyId: 'pty' }, { key: nextFrame!.key, ok: true, nativeId: 'msg_gugu_row-2' });
    await expect(next).resolves.toMatchObject({ status: 'accepted', nativeReceiptId: 'msg_gugu_row-2' });
  });

  it('leaves a handed-out frame unknown when its terminal ends before the ack', async () => {
    const target = ptyDouble();
    const forget = extensionInputChannels.track(sourceId, vi.fn());
    const first = poll(sourceId);
    const sent = submitThroughExtension({ pty: target.pty, session, sourceId, message: { id: 'row-1', text: 'hello' } });
    await first.frame;
    forget();
    const outcome = await sent.then(() => null, (error: unknown) => error as Error & { deliveryRejectedBeforeAdmission?: boolean });
    expect(outcome?.message).toBe('The terminal session ended before it answered for this message');
    expect(outcome?.deliveryRejectedBeforeAdmission).toBeUndefined();
  });

  it('fails visibly, unread, when the engine refuses it', async () => {
    const target = ptyDouble();
    const open = poll(sourceId);
    const sent = submitThroughExtension({ pty: target.pty, session, sourceId, message: { id: 'm1', text: 'hello' } });
    const frame = await open.frame;
    extensionInputChannels.ack({ sourceId, ptyId: 'pty' }, { key: frame!.key, ok: false, error: 'Session not found' });
    await expect(sent).rejects.toMatchObject({
      message: 'OpenCode refused the message: Session not found',
      deliveryRejectedBeforeAdmission: true,
    });
  });

  it('waits for the first turn it was given, and fails visibly if it never starts', async () => {
    const target = ptyDouble();
    poll(sourceId);
    let take!: () => void;
    const taken = new Promise<void>((resolve) => { take = resolve; });
    const engineInput = { hasTakenInput: () => false, whenInputTaken: () => taken, awaitsFirstTurn: () => true };
    const waiting = submitThroughExtension({ pty: target.pty, session, sourceId, message: { id: 'm1', text: 'a' }, engineInput });
    const rejected = expect(waiting).rejects.toMatchObject({ deliveryRejectedBeforeAdmission: true });
    await vi.advanceTimersByTimeAsync(15_000);
    await rejected;

    const startsLate = submitThroughExtension({ pty: target.pty, session, sourceId, message: { id: 'm2', text: 'b' }, engineInput });
    await vi.advanceTimersByTimeAsync(1_000);
    take();
    await vi.advanceTimersByTimeAsync(0);
    const frame = await poll(sourceId).frame;
    expect(frame).toMatchObject({ id: 'm2' });
    extensionInputChannels.ack({ sourceId, ptyId: 'pty' }, { key: frame!.key, ok: true, nativeId: 'n2' });
    await expect(startsLate).resolves.toMatchObject({ status: 'accepted' });
  });

  it('answers not-ready when the terminal exits while it waits', async () => {
    const target = ptyDouble();
    const sent = submitThroughExtension({ pty: target.pty, session, sourceId, message: { id: 'm1', text: 'hello' } });
    await vi.advanceTimersByTimeAsync(1_000);
    target.exit();
    await expect(sent).resolves.toEqual({ status: 'not-ready' });
  });

  it('keeps messages in order: the second goes out only after the first is acked', async () => {
    const target = ptyDouble();
    const first = poll(sourceId);
    const one = submitThroughExtension({ pty: target.pty, session, sourceId, message: { id: 'm1', text: 'one' } });
    const frameOne = await first.frame;
    const two = submitThroughExtension({ pty: target.pty, session, sourceId, message: { id: 'm2', text: 'two' } });
    const second = poll(sourceId);
    await vi.advanceTimersByTimeAsync(0);
    // The second poll is offered the unacked first again, not the second.
    expect(await second.frame).toEqual(frameOne);
    extensionInputChannels.ack({ sourceId, ptyId: 'pty' }, { key: frameOne!.key, ok: true, nativeId: 'n1' });
    await expect(one).resolves.toMatchObject({ status: 'accepted' });
    const frameTwo = await poll(sourceId).frame;
    expect(frameTwo).toMatchObject({ id: 'm2' });
    extensionInputChannels.ack({ sourceId, ptyId: 'pty' }, { key: frameTwo!.key, ok: true, nativeId: 'n2' });
    await expect(two).resolves.toMatchObject({ status: 'accepted' });
  });
});
