import { afterEach, describe, expect, it, vi } from 'vitest';
import { LiveWindowConversation } from '../../features/live-window/conversation';
import type { LiveWindowTransport } from '../../features/live-window/transport';
import type { LiveWindowResourceDescriptor } from '@shared/extensions/live-window-protocol';
import type { ProjectionHostPacket, ProjectionViewerPacket } from '@shared/extensions/projection-protocol';
import { colorOf, solid, videoSource } from './video-source';

const context = { conversationId: 'chat', deviceId: 'device', sessionId: 'session', agentId: 'agent', privateAgentChat: true, shown: true };
const source: LiveWindowResourceDescriptor = { id: 'page', type: 'task-page', sessionId: 'session', title: 'Actual page', size: { width: 640, height: 480 } };
let conversation: LiveWindowConversation | undefined;
let videos = new Map<string, ReturnType<typeof videoSource>>();
afterEach(() => { for (const video of videos.values()) video.close(); videos = new Map(); conversation?.dispose(); conversation = undefined; document.body.replaceChildren(); });
function setup(descriptor: LiveWindowResourceDescriptor = source) {
  let emit: (watch: string, packet: ProjectionHostPacket) => void = () => {};
  let watch = '';
  const unwatch = vi.fn(async () => {}), report = vi.fn();
  const send = vi.fn(async (args: { watchId: string; packet: ProjectionViewerPacket }) => { videos.get(args.watchId)?.heard(args.packet); });
  const watched = vi.fn(async (args: { watchId: string }) => { watch = args.watchId; });
  const transport: LiveWindowTransport = {
    list: vi.fn(async () => [descriptor]), observe: vi.fn(async () => () => {}),
    picture: () => ({ projection: {
      create: vi.fn(), publish: vi.fn(), close: vi.fn(), closed: vi.fn(), inputResult: vi.fn(), send, unwatch,
      watch: watched,
    }, onProjection: next => { emit = next; return () => { emit = () => {}; }; } }),
  };
  conversation = new LiveWindowConversation(context, 'desktop', transport, report);
  const current = conversation;
  /** The source's next picture on the watch there is now: red for the first, blue for the second. */
  const paint = async (sequence: number) => {
    const to = watch;
    videos.get(to)?.close();
    const video = videoSource(packet => emit(to, packet));
    videos.set(to, video);
    await video.connect('g');
    await video.draw({ sequence, width: 640, height: 480, mime: 'image/png', data: solid(sequence === 1 ? 'red' : 'blue') });
    await vi.waitFor(() => expect(video.shown).toContain(sequence));
  };
  return { current, transport, paint, unwatch, report, watched,
    end: () => {
      emit(watch, { type: 'state', generation: 'g', state: 'connecting' });
      emit(watch, { type: 'state', generation: 'g', state: 'closed', reason: 'The browser closed' });
    } };
}

describe('live conversation picture lifetime', () => {
  it('discovers a page created after a new turn when observing sources failed on entry', async () => {
    const s = setup(), off = vi.fn(), failure = new Error('source watch unavailable');
    let changed: (() => void) | undefined;
    vi.mocked(s.transport.list).mockResolvedValue([]);
    vi.mocked(s.transport.observe).mockRejectedValueOnce(failure).mockImplementation(async (_, notify) => {
      changed = notify; return off;
    });
    s.current.setVisible('chat', true);
    await vi.waitFor(() => expect(s.report).toHaveBeenCalledWith(failure));
    expect(s.transport.observe).toHaveBeenCalledTimes(1);
    s.current.setOperating(true);
    await vi.waitFor(() => expect(changed).toBeDefined());
    expect(s.watched).not.toHaveBeenCalled();
    vi.mocked(s.transport.list).mockResolvedValue([source]);
    changed?.();
    await vi.waitFor(() => expect(s.watched).toHaveBeenCalledTimes(1));
    await s.paint(1);
    expect(s.current.model.getSnapshot()).toMatchObject({ visible: true, source: { id: 'page' } });
    s.current.setOperating(false); s.current.setOperating(true);
    expect(s.transport.observe).toHaveBeenCalledTimes(2);
    s.current.setVisible('chat', false);
    expect(off).toHaveBeenCalledTimes(1);
  });
  // The host keeps the last frame's size after the window is gone ("No fresh picture"): a size is not a picture.
  it('has no size to draw until this view has painted a picture, whatever size the host remembers', async () => {
    const s = setup({ ...source, type: 'app-projection', appId: 'computer-use', appVersion: '0.5.1', size: { width: 372, height: 60 } });
    s.current.setOperating(true); s.current.setVisible('chat', true);
    await vi.waitFor(() => expect(s.watched).toHaveBeenCalledTimes(1));
    expect(s.current.model.getSnapshot()).toMatchObject({ visible: true, source: { id: 'page', size: null } });
    await s.paint(1);
    await vi.waitFor(() => expect(s.current.model.getSnapshot().source?.size).toEqual({ width: 640, height: 480 }));
    await s.current.refresh();
    expect(s.current.model.getSnapshot().source?.size).toEqual({ width: 640, height: 480 });
  });
  it('retains the decoded frame offline and removes it only on a successful host close read', async () => {
    const s = setup(); s.current.setOperating(true); s.current.setVisible('chat', true);
    await vi.waitFor(() => expect(s.watched).toHaveBeenCalledTimes(1));
    const picture = s.current.picture('page')!; document.body.append(picture); await s.paint(1);
    const last = picture.querySelector('video')!;
    await vi.waitFor(() => expect(colorOf(last)).toBe('red'));
    s.current.setConnected(false);
    await vi.waitFor(() => expect(s.unwatch).toHaveBeenCalledTimes(1));
    expect(s.current.model.getSnapshot()).toMatchObject({ connected: false, operating: false, visible: true, headerSource: { id: 'page' } });
    expect(colorOf(last)).toBe('red');
    vi.mocked(s.transport.list).mockResolvedValue([]);
    await s.current.refresh();
    expect(s.current.picture('page')).toBe(picture);
    s.current.setConnected(true); await s.current.refresh();
    expect(s.current.model.getSnapshot()).toMatchObject({ headerSource: null, visible: false, sources: [] });
    expect(s.current.picture('page')).toBeNull();
  });
  it('keeps the keyboard in the picture being typed in through a lost connection and the rejoin', async () => {
    const s = setup(); s.current.setOperating(true); s.current.setVisible('chat', true);
    await vi.waitFor(() => expect(s.watched).toHaveBeenCalledTimes(1));
    const picture = s.current.picture('page')!; document.body.append(picture); await s.paint(1);
    s.current.setSourceTab('picture');
    const first = picture.querySelector('textarea')!;
    await vi.waitFor(() => expect(first.disabled).toBe(false));
    first.focus();
    s.current.setConnected(false);
    expect(document.activeElement).toBe(first);
    s.current.setConnected(true);
    await vi.waitFor(() => expect(s.watched).toHaveBeenCalledTimes(2));
    await s.paint(2);
    await vi.waitFor(() => expect(picture.querySelectorAll('textarea')).toHaveLength(1));
    await vi.waitFor(() => expect(picture.querySelector('textarea')).not.toBe(first));
    expect(document.activeElement).toBe(picture.querySelector('textarea'));
  });
  it('ends picture watches on true close and uses a fresh watch when the tool row reopens it', async () => {
    const s = setup(); s.current.setOperating(true); s.current.setVisible('chat', true);
    await vi.waitFor(() => expect(s.watched).toHaveBeenCalledTimes(1));
    await s.paint(1); const first = s.watched.mock.calls[0]![0].watchId;
    s.current.model.dispatch({ type: 'close' });
    await vi.waitFor(() => expect(s.unwatch).toHaveBeenCalledTimes(1));
    expect(s.current.model.getSnapshot().visible).toBe(false);
    await s.current.refresh();
    s.current.setOperating(false); s.current.setOperating(true); await s.current.refresh();
    expect(s.watched).toHaveBeenCalledTimes(1);
    expect(s.current.model.getSnapshot().visible).toBe(false);
    s.current.model.dispatch({ type: 'show-from-tool', kind: 'browser' });
    await vi.waitFor(() => expect(s.watched).toHaveBeenCalledTimes(2));
    expect(s.watched.mock.calls[1]![0].watchId).not.toBe(first);
    expect(s.report).not.toHaveBeenCalled();
  });
  it('keeps the desktop window, its live picture and its input after the agent turn ends', async () => {
    const s = setup(); s.current.setOperating(true); s.current.setVisible('chat', true);
    await vi.waitFor(() => expect(s.current.picture('page')?.querySelector('video') ?? null).not.toBeNull());
    document.body.append(s.current.picture('page')!); await s.paint(1);
    s.current.setOperating(false);
    await s.current.refresh();
    expect(s.current.model.getSnapshot()).toMatchObject({ operating: false, visible: true, presentation: { mode: 'floating' } });
    expect(s.unwatch).not.toHaveBeenCalled();
    // The small window is only watched; the picture tab is where the person operates it.
    expect(s.current.picture('page')!.querySelector('textarea')!.disabled).toBe(true);
    s.current.setSourceTab('picture');
    await vi.waitFor(() => expect(s.current.picture('page')!.querySelector('textarea')!.disabled).toBe(false));
    await s.paint(2);
    expect(s.report).not.toHaveBeenCalled();
  });
  it('replaces a frozen Computer picture only when the resumed watch has painted its new frame', async () => {
    const s = setup({ ...source, type: 'app-projection', appId: 'computer-use', appVersion: '0.5.1' });
    s.current.setOperating(true); s.current.setVisible('chat', true);
    await vi.waitFor(() => expect(s.watched).toHaveBeenCalledTimes(1));
    const picture = s.current.picture('page')!; document.body.append(picture);
    await s.paint(1); const last = picture.querySelector('video')!;
    await vi.waitFor(() => expect(colorOf(last)).toBe('red'));
    s.current.setVisible('chat', false);
    await vi.waitFor(() => expect(s.unwatch).toHaveBeenCalledTimes(1));
    s.current.setVisible('chat', true);
    await vi.waitFor(() => expect(s.watched).toHaveBeenCalledTimes(2));
    expect(colorOf(last)).toBe('red');
    await s.paint(2);
    await vi.waitFor(() => expect(picture.querySelectorAll('video')).toHaveLength(1));
    await vi.waitFor(() => expect(colorOf(picture.querySelector('video')!)).toBe('blue'));
    expect(s.report).not.toHaveBeenCalled();
  });
  it('streams no picture while a page tab is on screen, and resumes once it leaves', async () => {
    const s = setup();
    s.current.setOperating(true); s.current.setVisible('chat', true);
    await vi.waitFor(() => expect(s.watched).toHaveBeenCalledTimes(1));
    s.current.setSourceTab('page');
    await vi.waitFor(() => expect(s.unwatch).toHaveBeenCalledTimes(1));
    expect(s.current.model.getSnapshot()).toMatchObject({ visible: true, presentation: { mode: 'floating' } });
    s.current.setSourceTab(null);
    await vi.waitFor(() => expect(s.watched).toHaveBeenCalledTimes(2));
    expect(s.report).not.toHaveBeenCalled();
  });
  it('keeps streaming the same picture into the picture tab (a computer on another machine)', async () => {
    const s = setup({ ...source, id: 'computer', type: 'app-projection', appId: 'computer-use', appVersion: '0.5.1' });
    s.current.setOperating(true); s.current.setVisible('chat', true);
    await vi.waitFor(() => expect(s.watched).toHaveBeenCalledTimes(1));
    const picture = s.current.picture('computer');
    s.current.setSourceTab('picture'); s.current.setVisible('tab', true); s.current.setVisible('chat', false);
    await s.paint(1);
    expect(s.current.picture('computer')).toBe(picture);
    expect(s.unwatch).not.toHaveBeenCalled();
    expect(s.watched).toHaveBeenCalledTimes(1);
    expect(s.report).not.toHaveBeenCalled();
  });
  it('reconciles a closed browser stream before the surrounding agent turn ends', async () => {
    const s = setup(); s.current.setOperating(true); s.current.setVisible('chat', true);
    await vi.waitFor(() => expect(s.watched).toHaveBeenCalledTimes(1));
    await s.paint(1);
    vi.mocked(s.transport.list).mockResolvedValue([]);
    s.end();
    await vi.waitFor(() => expect(s.current.model.getSnapshot()).toMatchObject({ visible: false, operating: false, headerSource: null }));
    expect(s.current.picture('page')).toBeNull();
    expect(s.report).not.toHaveBeenCalled();
  });
  it('reconciles a source that closes while its initial watch is still being admitted', async () => {
    const s = setup(), admitted = Promise.withResolvers<void>();
    const watch = s.watched.getMockImplementation()!;
    s.watched.mockImplementationOnce(async args => { await watch(args); await admitted.promise; });
    s.current.setOperating(true); s.current.setVisible('chat', true);
    await vi.waitFor(() => expect(s.watched).toHaveBeenCalledTimes(1));
    vi.mocked(s.transport.list).mockResolvedValue([]);
    s.end(); admitted.resolve();
    await vi.waitFor(() => expect(s.current.model.getSnapshot()).toMatchObject({ visible: false, headerSource: null }));
    expect(s.report).not.toHaveBeenCalled();
  });
  it('reports a failed initial watch without starting a resource refresh and retry loop', async () => {
    const s = setup(), failure = new Error('watch admission refused');
    s.watched.mockRejectedValueOnce(failure);
    s.current.setOperating(true); s.current.setVisible('chat', true);
    await vi.waitFor(() => expect(s.report).toHaveBeenCalledWith(failure));
    expect(s.watched).toHaveBeenCalledTimes(1);
    expect(s.transport.list).toHaveBeenCalledTimes(1);
  });
  it.each([{ type: 'show-from-tool', kind: 'browser' }, { type: 'select-source', sourceId: 'page' }] as const)(
    'retries a refused picture on an explicit $type even when already selected', async action => {
      const s = setup();
      s.watched.mockRejectedValueOnce(new Error('temporarily unavailable'));
      s.current.setOperating(true); s.current.setVisible('chat', true);
      await vi.waitFor(() => expect(s.report).toHaveBeenCalledTimes(1));
      const picture = s.current.picture('page')!;
      document.body.append(picture);
      expect(picture.querySelector('video')).toBeNull();
      expect(s.current.model.getSnapshot()).toMatchObject({ visible: true, source: { id: 'page' } });
      s.current.model.dispatch(action);
      s.current.model.dispatch(action);
      expect(s.watched).toHaveBeenCalledTimes(2);
      await s.paint(1);
      expect(picture.querySelector('video')?.videoWidth).toBe(640);
      s.current.model.dispatch(action);
      expect(s.watched).toHaveBeenCalledTimes(2);
      expect(s.transport.list).toHaveBeenCalledTimes(1);
    });
  it.each([{ type: 'show-from-tool', kind: 'browser' }, { type: 'select-source', sourceId: 'page' }] as const)(
    'replaces a closed watch only on explicit $type while the host still lists its source', async action => {
      const s = setup(); s.current.setOperating(true); s.current.setVisible('chat', true);
      await vi.waitFor(() => expect(s.watched).toHaveBeenCalledTimes(1));
      const picture = s.current.picture('page')!; document.body.append(picture);
      await s.paint(1);
      const old = picture.querySelector('video')!;
      s.end();
      await vi.waitFor(() => expect(s.transport.list).toHaveBeenCalledTimes(2));
      await s.current.refresh();
      if (action.type === 'show-from-tool') s.current.model.dispatch({ type: 'reveal', shown: true });
      expect(s.watched).toHaveBeenCalledTimes(1);
      s.current.model.dispatch(action);
      expect(s.watched).toHaveBeenCalledTimes(2);
      s.current.model.dispatch(action);
      expect(s.watched).toHaveBeenCalledTimes(2);
      expect(s.unwatch).toHaveBeenCalledTimes(1);
      expect(old.isConnected).toBe(true);
      await s.paint(2);
      await vi.waitFor(() => expect(old.isConnected).toBe(false));
      expect(picture.querySelector('video')?.videoWidth).toBe(640);
      s.current.model.dispatch(action);
      expect(s.watched).toHaveBeenCalledTimes(2);
    });
  it('targets only the reselected watch until it opens, then recovers the other displayed picture', async () => {
    const s = setup(), admitted = Promise.withResolvers<void>();
    vi.mocked(s.transport.list).mockResolvedValue([source,
      { ...source, id: 'computer', type: 'app-projection', appId: 'computer-use', appVersion: '0.5.1', activity: 2 }]);
    s.watched.mockRejectedValueOnce(new Error('page unavailable')).mockRejectedValueOnce(new Error('computer unavailable'));
    s.current.setOperating(true); s.current.setVisible('chat', true);
    await vi.waitFor(() => expect(s.report).toHaveBeenCalledTimes(2));
    expect(s.current.model.getSnapshot().source?.id).toBe('computer');
    s.watched.mockImplementationOnce(() => admitted.promise);
    s.current.model.dispatch({ type: 'select-source', sourceId: 'computer' });
    s.current.model.dispatch({ type: 'select-source', sourceId: 'computer' });
    expect(s.watched).toHaveBeenCalledTimes(3);
    expect(s.watched).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'computer' }));
    admitted.resolve();
    await vi.waitFor(() => expect(s.watched).toHaveBeenCalledTimes(4));
    expect(s.watched).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'page' }));
    expect(s.transport.list).toHaveBeenCalledTimes(1);
  });
  it('does not let a delayed read from the previous visibility overwrite a newly opened conversation', async () => {
    const s = setup(); const first = Promise.withResolvers<readonly LiveWindowResourceDescriptor[]>();
    vi.mocked(s.transport.list).mockImplementationOnce(() => first.promise);
    s.current.setVisible('chat', true);
    await vi.waitFor(() => expect(s.transport.list).toHaveBeenCalledTimes(1));
    s.current.setVisible('chat', false); s.current.setVisible('chat', true);
    await Promise.resolve(); first.resolve([]);
    await vi.waitFor(() => expect(s.transport.list).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(s.current.model.getSnapshot().sources.map(item => item.id)).toEqual(['page']));
    expect(s.report).not.toHaveBeenCalled();
  });
  it('never enumerates pictures for a group conversation', async () => {
    const s = setup(); s.current.dispose();
    conversation = new LiveWindowConversation({ ...context, privateAgentChat: false }, 'desktop', s.transport, s.report);
    conversation.setOperating(true); conversation.setVisible('group', true); await conversation.refresh();
    expect(s.transport.list).not.toHaveBeenCalled(); expect(s.transport.observe).not.toHaveBeenCalled();
    expect(conversation.model.getSnapshot().visible).toBe(false);
  });
});
