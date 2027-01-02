import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { type ProjectionHostPacket, type ProjectionInput } from '@shared/extensions/projection-protocol';
import { PROJECTION_COPY_LENGTH } from '@shared/extensions/projection-ask';
import { liveWindowSourcesChanged } from '../app-pages/live-window-source-changes';
import type { SessionAppPageScreenFrame, SessionAppPageScreenTarget } from './server-session-browser';
import { watchPageHandover } from './page-handover';
import { connectSessionAppPageScreen, releaseHeld, sessionAppPageInput, type HeldInput } from './session-app-page-screen';

const frame = { width: 1280, height: 720 };
const held = (): HeldInput => ({ buttons: new Set(), keys: new Set() });

describe('the person\'s input on a task page\'s picture, as page input (#1607 node 5)', () => {
  it('points land on the page\'s CSS pixels, with the buttons held and the modifiers pressed', () => {
    const own = held();
    expect(sessionAppPageInput({ kind: 'pointer', action: 'down', x: 0.5, y: 0.25, button: 'left', modifiers: ['shift', 'control'] }, frame, own)).toEqual([
      { method: 'Input.dispatchMouseEvent', params: { type: 'mousePressed', x: 640, y: 180, modifiers: 10, buttons: 1, button: 'left', clickCount: 1 } },
    ]);
    expect(sessionAppPageInput({ kind: 'pointer', action: 'move', x: 0.75, y: 0.5, button: 'left' }, frame, own)[0]!.params)
      .toMatchObject({ type: 'mouseMoved', x: 960, y: 360, buttons: 1, button: 'left' });
    expect(sessionAppPageInput({ kind: 'pointer', action: 'up', x: 0.75, y: 0.5, button: 'left' }, frame, own)[0]!.params)
      .toMatchObject({ type: 'mouseReleased', buttons: 0, button: 'left', clickCount: 1 });
    expect(own.buttons.size).toBe(0);
  });

  it('wheel scrolls where it is; keys that type nothing carry their key code; text is inserted as typed', () => {
    const own = held();
    expect(sessionAppPageInput({ kind: 'wheel', x: 0.1, y: 0.1, deltaX: 0, deltaY: 120 }, frame, own)[0]!.params)
      .toEqual({ type: 'mouseWheel', x: 128, y: 72, modifiers: 0, deltaX: 0, deltaY: 120 });
    expect(sessionAppPageInput({ kind: 'key', action: 'down', key: 'Enter' }, frame, own)[0]!.params)
      .toEqual({ type: 'keyDown', key: 'Enter', modifiers: 0, windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r' });
    expect(sessionAppPageInput({ kind: 'key', action: 'down', key: 'ArrowDown' }, frame, own)[0]!.params)
      .toEqual({ type: 'rawKeyDown', key: 'ArrowDown', modifiers: 0, windowsVirtualKeyCode: 40, nativeVirtualKeyCode: 40 });
    expect(sessionAppPageInput({ kind: 'key', action: 'down', key: 'a', modifiers: ['meta'] }, frame, own)[0]!.params)
      .toMatchObject({ key: 'a', modifiers: 4, windowsVirtualKeyCode: 65 });
    expect(sessionAppPageInput({ kind: 'text', text: '你好' }, frame, own)).toEqual([{ method: 'Input.insertText', params: { text: '你好' } }]);
    // Leaving releases exactly what is still held.
    expect(releaseHeld(own).map(command => command.params)).toEqual([
      { type: 'keyUp', key: 'Enter' }, { type: 'keyUp', key: 'ArrowDown' }, { type: 'keyUp', key: 'a' },
    ]);
    expect(own.keys.size).toBe(0);
  });

  it('tells the page a double click, and names the editing shortcuts a menu would otherwise carry out', () => {
    const held: HeldInput = { buttons: new Set(), keys: new Set() };
    const size = { width: 100, height: 100 };
    const params = (input: ProjectionInput) => sessionAppPageInput(input, size, held)[0]!.params;
    expect(params({ kind: 'pointer', action: 'down', button: 'left', x: 0, y: 0, clicks: 2 })).toMatchObject({ clickCount: 2 });
    const chord = (key: string, ...modifiers: Array<'control' | 'meta' | 'shift' | 'alt'>) => params({ kind: 'key', action: 'down', key, modifiers }).commands;
    expect([chord('a', 'control'), chord('a', 'meta'), chord('z', 'meta'), chord('Z', 'control', 'shift'), chord('y', 'control')])
      .toEqual([['selectAll'], ['selectAll'], ['undo'], ['redo'], ['redo']]);
    expect([chord('a'), chord('a', 'control', 'alt'), chord('b', 'control')]).toEqual([undefined, undefined, undefined]);
  });
});

function fakePage(over: Pick<SessionAppPageScreenTarget, 'surface'> = {}) {
  const emitter = new EventEmitter();
  let onFrame: ((frame: SessionAppPageScreenFrame) => void) | null = null;
  const page = {
    startScreen: vi.fn(async (listener: (frame: SessionAppPageScreenFrame) => void) => { onFrame = listener; }),
    stopScreen: vi.fn(async () => { onFrame = null; }),
    input: vi.fn(async (_method: string, _params?: unknown) => ({})),
    inFocus: vi.fn(async (_code: string): Promise<unknown> => ''),
    isDestroyed: (): boolean => false,
    once: (event: 'destroyed', listener: () => void) => emitter.once(event, listener),
    state: vi.fn(() => ({ url: 'https://example.com/', title: 'Example', isLoading: false, canGoBack: false, canGoForward: false })),
    control: vi.fn(async () => {}),
    on: (event: 'state', listener: () => void) => emitter.on(event, listener),
    off: (event: 'state', listener: () => void) => emitter.off(event, listener),
    ...over,
  } satisfies SessionAppPageScreenTarget;
  return { page, paint: (data = 'aGVsbG8=') => onFrame?.({ data, width: 1280, height: 720 }), destroy: () => emitter.emit('destroyed'),
    changed: () => emitter.emit('state') };
}
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

describe('a task page watched from another computer', () => {
  it('starts painting for its first viewer, sends input against the picture shown, and stops with the last viewer', async () => {
    const { page, paint } = fakePage();
    const packets: ProjectionHostPacket[] = [];
    const viewer = await connectSessionAppPageScreen('task-screen-1', async () => page, packet => packets.push(packet));
    expect(page.startScreen).toHaveBeenCalledOnce();
    paint();
    await tick();
    const generation = (packets[0] as { generation: string }).generation;
    expect(packets.filter(p => p.type === 'frame').map(p => p.type === 'frame' && p.frame)).toEqual([
      { sequence: 1, width: 1280, height: 720, mime: 'image/jpeg', data: 'aGVsbG8=' }]);
    await viewer.receive({ type: 'ack', generation, frame: 1 });
    // Chrome sends the next frame when the page paints: an acknowledged picture asks for no new capture.
    expect(page.startScreen).toHaveBeenCalledOnce();
    await viewer.receive({ type: 'input', generation, frame: 1, sequence: 1, input: { kind: 'pointer', action: 'down', x: 0.5, y: 0.5, button: 'left' } });
    expect(page.input).toHaveBeenCalledWith('Input.dispatchMouseEvent', expect.objectContaining({ type: 'mousePressed', x: 640, y: 360 }));
    viewer.close();
    await tick();
    // The held button is released, and nobody watching means no painting.
    expect(page.input).toHaveBeenLastCalledWith('Input.dispatchMouseEvent', expect.objectContaining({ type: 'mouseReleased', button: 'left' }));
    expect(page.stopScreen).toHaveBeenCalled();
  });

  it('pauses only the borrowed page the person edits, before forwarding their text', async () => {
    const { page, paint } = fakePage();
    const target = new EventEmitter();
    const hand = watchPageHandover(target as never), other = watchPageHandover(new EventEmitter() as never);
    const watched = { ...page, surface: target };
    const packets: ProjectionHostPacket[] = [];
    const viewer = await connectSessionAppPageScreen('task-handover', async () => watched, packet => packets.push(packet));
    try {
      paint();
      await tick();
      const generation = (packets[0] as { generation: string }).generation;
      await viewer.receive({ type: 'ack', generation, frame: 1 });
      await viewer.receive({ type: 'input', generation, frame: 1, sequence: 1, input: { kind: 'pointer', action: 'move', x: 0.1, y: 0.1, button: 'left' } });
      expect(hand.signal.aborted).toBe(false);
      await viewer.receive({ type: 'compose', generation });
      expect(hand.signal.aborted).toBe(true);
      const paused: boolean[] = [];
      page.input.mockImplementation(async () => { paused.push(hand.signal.aborted); return {}; });
      await viewer.receive({ type: 'input', generation, frame: 1, sequence: 2, input: { kind: 'text', text: '人', source: 'ime' } });
      expect(paused).toEqual([true]);
      expect(other.signal.aborted).toBe(false);
    } finally { viewer.close(); hand.dispose(); other.dispose(); }
  });

  it('takes an ACK for the connection this one replaced as nothing to do, and still waits for its own', async () => {
    const { page, paint } = fakePage();
    const packets: ProjectionHostPacket[] = [];
    const viewer = await connectSessionAppPageScreen('task-screen-replaced', async () => page, packet => packets.push(packet));
    paint();
    await tick();
    const generation = (packets[0] as { generation: string }).generation;
    await viewer.receive({ type: 'ack', generation: 'the-replaced-one', frame: 1 });
    paint('d29ybGQ=');
    await tick();
    expect(packets.filter(packet => packet.type === 'frame')).toHaveLength(1);
    await viewer.receive({ type: 'ack', generation, frame: 1 });
    expect(packets.filter(packet => packet.type === 'frame')).toHaveLength(2);
    viewer.close();
  });

  it('hands each input to Chrome before the one before it is answered, in order, on an older picture too', async () => {
    const { page, paint } = fakePage();
    // A busy page: Chrome answers none of them yet.
    page.input.mockImplementation(() => new Promise(() => {}));
    const packets: ProjectionHostPacket[] = [];
    const viewer = await connectSessionAppPageScreen('task-screen-busy', async () => page, packet => packets.push(packet));
    paint();
    await tick();
    const generation = (packets[0] as { generation: string }).generation;
    await viewer.receive({ type: 'ack', generation, frame: 1 });
    paint();
    await tick();
    await viewer.receive({ type: 'ack', generation, frame: 2 });
    // Typed while picture 1 was shown; picture 2 is shown by the time they arrive.
    for (let sequence = 1; sequence <= 100; sequence++) {
      // Closing the viewer at the end ends the ones Chrome never answered.
      viewer.receive({ type: 'input', generation, frame: 1, sequence, input: { kind: 'text', text: String(sequence) } }).catch(() => {});
    }
    await tick();
    expect(page.input.mock.calls.map(call => ((call as unknown[])[1] as { text: string }).text))
      .toEqual(Array.from({ length: 100 }, (_, index) => String(index + 1)));
    viewer.close();
  });

  it('two viewers of one tab share its screen: one capture, and the page follows whoever last acted', async () => {
    // This computer's tabs are wrapped anew for every viewer; the tab itself is the surface.
    const surface = {};
    const first = fakePage({ surface }), second = fakePage({ surface });
    const packets: ProjectionHostPacket[][] = [[], []];
    const one = await connectSessionAppPageScreen('task-screen-shared', async () => first.page, packet => packets[0]!.push(packet));
    const two = await connectSessionAppPageScreen('task-screen-shared', async () => second.page, packet => packets[1]!.push(packet));
    first.paint();
    await tick();
    expect(second.page.startScreen).not.toHaveBeenCalled();
    const [a, b] = packets.map(list => (list[0] as { generation: string }).generation);
    await one.receive({ type: 'ack', generation: a!, frame: 1 });
    await two.receive({ type: 'ack', generation: b!, frame: 1 });
    const input = { kind: 'pointer', action: 'down', x: 0.5, y: 0.5, button: 'left' } as const;
    await one.receive({ type: 'input', generation: a!, frame: 1, sequence: 1, input });
    const sent = () => first.page.input.mock.calls.length;
    // The other one only passes over the picture, or lets go of nothing: the first keeps its button.
    const held = sent();
    await two.receive({ type: 'input', generation: b!, frame: 1, sequence: 1, input: { kind: 'pointer', action: 'move', x: 0.2, y: 0.2, button: 'left' } });
    await two.receive({ type: 'input', generation: b!, frame: 1, sequence: 2, input: { ...input, action: 'up' } });
    expect(sent()).toBe(held);
    // It presses, with the first gone without a word: the first one's button is let go, then this press goes in.
    await two.receive({ type: 'input', generation: b!, frame: 1, sequence: 3, input });
    expect(first.page.input.mock.calls.slice(held).map(call => (call[1] as { type: string }).type)).toEqual(['mouseReleased', 'mousePressed']);
    // The release lands where the first one's pointer was, so a drag ends where it had got to.
    expect(first.page.input.mock.calls[held]![1]).toMatchObject({ x: 640, y: 360 });
    // And back again, with no one having to say they are done.
    await one.receive({ type: 'input', generation: a!, frame: 1, sequence: 2, input: { kind: 'text', text: 'back' } });
    expect(first.page.input).toHaveBeenLastCalledWith('Input.insertText', { text: 'back' });
    for (const list of packets) expect(list.filter(packet => packet.type === 'state' && packet.state === 'connecting')).toHaveLength(1);
    one.close();
    two.close();
    await tick();
    expect(first.page.stopScreen).toHaveBeenCalledOnce();
  });

  it('a composition another viewer interrupted goes nowhere: its text is refused, not put where that one now types', async () => {
    const surface = {};
    const first = fakePage({ surface }), second = fakePage({ surface });
    const packets: ProjectionHostPacket[][] = [[], []];
    const one = await connectSessionAppPageScreen('task-screen-compose', async () => first.page, packet => packets[0]!.push(packet));
    const two = await connectSessionAppPageScreen('task-screen-compose', async () => second.page, packet => packets[1]!.push(packet));
    first.paint();
    await tick();
    const [a, b] = packets.map(list => (list[0] as { generation: string }).generation);
    await one.receive({ type: 'ack', generation: a!, frame: 1 });
    await two.receive({ type: 'ack', generation: b!, frame: 1 });
    const composed = (text: string) => ({ kind: 'text', text, source: 'ime' }) as const;
    await one.receive({ type: 'compose', generation: a! });
    await two.receive({ type: 'input', generation: b!, frame: 1, sequence: 1, input: { kind: 'pointer', action: 'down', x: 0.5, y: 0.5, button: 'left' } });
    const before = first.page.input.mock.calls.length;
    await expect(one.receive({ type: 'input', generation: a!, frame: 1, sequence: 1, input: composed('一') }))
      .rejects.toMatchObject({ outcome: { status: 'rejected' } });
    expect(first.page.input.mock.calls).toHaveLength(before);
    // Composing again takes the page back, and that text goes in.
    await one.receive({ type: 'compose', generation: a! });
    await one.receive({ type: 'input', generation: a!, frame: 1, sequence: 2, input: composed('二') });
    expect(first.page.input).toHaveBeenLastCalledWith('Input.insertText', { text: '二' });
    one.close();
    two.close();
  });

  it('gives those still watching their own size back when the viewer whose size the page has leaves', async () => {
    const surface = {};
    const first = fakePage({ surface }), second = fakePage({ surface });
    const one = await connectSessionAppPageScreen('task-screen-size', async () => first.page, () => {});
    const two = await connectSessionAppPageScreen('task-screen-size', async () => second.page, () => {});
    const wide = { action: 'resize', width: 1200, height: 800, scale: 1 } as const;
    await one.control(wide);
    await two.control({ action: 'resize', width: 390, height: 700, scale: 2 });
    two.close();
    expect(first.page.control).toHaveBeenLastCalledWith(wide);
    one.close();
  });

  it('the toolbar there sees where the page is as it changes, and drives it', async () => {
    const { page, changed } = fakePage();
    const states: unknown[] = [];
    const viewer = await connectSessionAppPageScreen('task-screen-3', async () => page, () => {}, state => states.push(state));
    expect(states).toEqual([expect.objectContaining({ url: 'https://example.com/', title: 'Example' })]);
    page.state.mockReturnValue({ url: 'https://example.org/', title: 'Org', isLoading: true, canGoBack: true, canGoForward: false });
    changed();
    expect(states.at(-1)).toEqual({ url: 'https://example.org/', title: 'Org', isLoading: true, canGoBack: true, canGoForward: false });
    await viewer.control({ action: 'back' });
    expect(page.control).toHaveBeenCalledWith({ action: 'back' });
    viewer.close();
    changed();
    // A viewer that left hears nothing more.
    expect(states).toHaveLength(2);
  });

  it('shares one target between local and remote views, even while another tab opens in the same task', async () => {
    const first = fakePage(), second = fakePage();
    const local = await connectSessionAppPageScreen('local-1', async () => first.page, () => {});
    const remote = await connectSessionAppPageScreen('task', async () => first.page, () => {});
    // The viewer that joined has no picture yet: the page is painted again for it.
    expect(first.page.startScreen).toHaveBeenCalledTimes(2);
    const replacement = await connectSessionAppPageScreen('task', async () => second.page, () => {});
    local.close();
    await tick();
    expect(first.page.stopScreen).not.toHaveBeenCalled();
    expect(second.page.startScreen).toHaveBeenCalledOnce();
    remote.close();
    replacement.close();
    await tick();
    expect(first.page.stopScreen).toHaveBeenCalledOnce();
    expect(second.page.stopScreen).toHaveBeenCalledOnce();
  });

  it.each([['answers', () => Promise.resolve({})], ['is too busy to answer', () => new Promise<object>(() => {})]])(
    'watching again at once keeps the picture coming, and releases what was held, when the page %s', async (_page, answer) => {
      const { page, paint } = fakePage();
      page.input.mockImplementation(answer);
      const packets: ProjectionHostPacket[] = [];
      const first = await connectSessionAppPageScreen('task-screen-again', async () => page, packet => packets.push(packet));
      paint();
      await tick();
      const generation = (packets[0] as { generation: string }).generation;
      await first.receive({ type: 'ack', generation, frame: 1 });
      first.receive({ type: 'input', generation, frame: 1, sequence: 1, input: { kind: 'pointer', action: 'down', x: 0.5, y: 0.5, button: 'left' } }).catch(() => {});
      first.receive({ type: 'input', generation, frame: 1, sequence: 2, input: { kind: 'key', action: 'down', key: 'Shift' } }).catch(() => {});
      await tick();
      // The picture lost the focus: the viewer leaves, and two watch again in the same moment.
      first.close();
      const again: ProjectionHostPacket[][] = [[], []];
      const viewers = await Promise.all(again.map(list => connectSessionAppPageScreen('task-screen-again', async () => page, packet => list.push(packet))));
      await tick();
      expect(page.input).toHaveBeenCalledWith('Input.dispatchMouseEvent', expect.objectContaining({ type: 'mouseReleased', button: 'left' }));
      expect(page.input).toHaveBeenLastCalledWith('Input.dispatchKeyEvent', expect.objectContaining({ type: 'keyUp', key: 'Shift' }));
      expect(page.stopScreen).toHaveBeenCalledOnce();
      paint();
      await tick();
      for (const list of again) expect(list.filter(packet => packet.type === 'frame')).toHaveLength(1);
      for (const viewer of viewers) viewer.close();
      await tick();
      expect(page.stopScreen).toHaveBeenCalledTimes(2);
    });

  it('gives what a copy or cut takes to the viewer, keeping the key back; with nothing to take the key is the page\'s', async () => {
    const { page, paint } = fakePage();
    const packets: ProjectionHostPacket[] = [];
    const viewer = await connectSessionAppPageScreen('task-screen-copy', async () => page, packet => packets.push(packet), () => {}, true);
    paint();
    await tick();
    const generation = (packets[0] as { generation: string }).generation;
    await viewer.receive({ type: 'ack', generation, frame: 1 });
    let sequence = 0;
    const press = (key: string) => viewer.receive({ type: 'input', generation, frame: 1, sequence: ++sequence, input: { kind: 'key', action: 'down', key, modifiers: ['control'] } });
    let taken: (text: string) => void = () => {};
    page.inFocus.mockImplementationOnce(() => new Promise<string>(resolve => { taken = resolve; }));
    const copy = press('c');
    const after = press('a');
    await tick();
    // What follows waits for the copy, so it cannot change what was being copied.
    expect(page.input).not.toHaveBeenCalled();
    taken('words');
    await Promise.all([copy, after]);
    expect(packets.at(-1)).toMatchObject({ type: 'ask', ask: { kind: 'copy', text: 'words' } });
    expect(page.input.mock.calls.map(call => (call[1] as { key: string }).key)).toEqual(['a']);
    await press('x');
    expect(page.inFocus.mock.calls.at(-1)![0]).toContain("'cut'");
    expect(page.input).toHaveBeenLastCalledWith('Input.dispatchKeyEvent', expect.objectContaining({ key: 'x', type: 'rawKeyDown' }));
    // Too much to carry: the viewer is told, and the key goes nowhere.
    page.inFocus.mockResolvedValueOnce(null);
    await press('c');
    expect(packets.at(-1)).toMatchObject({ type: 'ask', ask: { kind: 'copy', text: null } });
    expect(page.input).toHaveBeenCalledTimes(2);
    // Another viewer acting while the page is still answering does not get what this one copied.
    const others: ProjectionHostPacket[] = [];
    const other = await connectSessionAppPageScreen('task-screen-copy', async () => page, packet => others.push(packet), () => {}, true);
    paint('d29ybGQ=');
    await tick();
    const its = (others[0] as { generation: string }).generation;
    await other.receive({ type: 'ack', generation: its, frame: 2 });
    page.inFocus.mockImplementationOnce(() => new Promise<string>(resolve => { taken = resolve; }));
    const mine = press('c');
    await tick();
    const theirs = other.receive({ type: 'input', generation: its, frame: 2, sequence: 1, input: { kind: 'text', text: 'x' } });
    await tick();
    taken('only mine');
    await Promise.all([mine, theirs]);
    expect(packets.filter(packet => packet.type === 'ask').at(-1)).toMatchObject({ ask: { text: 'only mine' } });
    expect(others.filter(packet => packet.type === 'ask')).toEqual([]);
    other.close();
    viewer.close();
  });

  it('takes every key that copies or cuts, and carries no more than the limit of what a page names itself', async () => {
    const { page, paint } = fakePage();
    const packets: ProjectionHostPacket[] = [];
    const viewer = await connectSessionAppPageScreen('task-screen-copy-keys', async () => page, packet => packets.push(packet), () => {}, true);
    paint();
    await tick();
    const generation = (packets[0] as { generation: string }).generation;
    await viewer.receive({ type: 'ack', generation, frame: 1 });
    let sequence = 0;
    const press = (key: string, ...modifiers: Array<'control' | 'meta' | 'shift' | 'alt'>) =>
      viewer.receive({ type: 'input', generation, frame: 1, sequence: ++sequence, input: { kind: 'key', action: 'down', key, modifiers } });
    const scripts = () => page.inFocus.mock.calls.map(([code]) => /const own = named\('cut'\)/.test(code) ? 'cut' : 'copy');
    await press('Insert', 'control');
    await press('Delete', 'shift');
    await press('c', 'meta');
    expect(scripts()).toEqual(['copy', 'cut', 'copy']);
    // Paste, a plain Delete, a capital and another shortcut are the page's keys.
    await press('Insert', 'shift');
    await press('Delete');
    await press('C', 'shift');
    await press('c', 'control', 'shift');
    expect(scripts()).toHaveLength(3);
    page.inFocus.mockResolvedValueOnce('x'.repeat(PROJECTION_COPY_LENGTH + 1));
    await press('c', 'control');
    expect(packets.at(-1)).toMatchObject({ type: 'ask', ask: { kind: 'copy', text: null } });
    viewer.close();
  });

  it('a viewer who leaves while a copy is being taken still has what they pressed after it let go', async () => {
    const { page, paint } = fakePage();
    const packets: ProjectionHostPacket[] = [];
    const viewer = await connectSessionAppPageScreen('task-screen-leaving', async () => page, packet => packets.push(packet));
    paint();
    await tick();
    const generation = (packets[0] as { generation: string }).generation;
    await viewer.receive({ type: 'ack', generation, frame: 1 });
    let taken: (text: string) => void = () => {};
    page.inFocus.mockImplementationOnce(() => new Promise<string>(resolve => { taken = resolve; }));
    viewer.receive({ type: 'input', generation, frame: 1, sequence: 1, input: { kind: 'key', action: 'down', key: 'c', modifiers: ['control'] } }).catch(() => {});
    viewer.receive({ type: 'input', generation, frame: 1, sequence: 2, input: { kind: 'pointer', action: 'down', x: 0.5, y: 0.5, button: 'left' } }).catch(() => {});
    await tick();
    viewer.close();
    await tick();
    taken('words');
    await tick();
    expect(page.input.mock.calls.map(call => (call[1] as { type: string }).type)).toEqual(['mousePressed', 'mouseReleased']);
  });

  it('watching never opens a page: with none the viewer is told so, and hears when the task has one', async () => {
    let current: ReturnType<typeof fakePage> | null = null;
    const packets: ProjectionHostPacket[] = [], states: unknown[] = [];
    const resolve = vi.fn(async () => current?.page ?? null);
    const viewer = await connectSessionAppPageScreen('task-waiting', resolve, packet => packets.push(packet), state => states.push(state));
    expect(packets.map(packet => packet.type === 'state' && packet.state)).toEqual(['connecting', 'closed']);
    await expect(viewer.control({ action: 'reload' })).rejects.toMatchObject({ code: 'not-found' });
    // The size is kept for the page to come.
    await viewer.control({ action: 'resize', width: 390, height: 700, scale: 2 });
    current = fakePage();
    liveWindowSourcesChanged('task-waiting');
    await vi.waitFor(() => expect(current!.page.startScreen).toHaveBeenCalledOnce());
    current.paint();
    await tick();
    expect(packets.at(-1)).toMatchObject({ type: 'frame' });
    expect(states).toHaveLength(1);
    expect(current.page.control).toHaveBeenCalledWith({ action: 'resize', width: 390, height: 700, scale: 2 });
    viewer.close();
    await tick();
    expect(current.page.stopScreen).toHaveBeenCalledOnce();
    // A watch that ended looks no more.
    const looked = resolve.mock.calls.length;
    liveWindowSourcesChanged('task-waiting');
    await tick();
    expect(resolve).toHaveBeenCalledTimes(looked);
  });

  it('lets go of a page that is given back while it stands: no picture of it, and no input to it', async () => {
    const lent = fakePage();
    let current: ReturnType<typeof fakePage> | null = lent;
    const packets: ProjectionHostPacket[] = [];
    const viewer = await connectSessionAppPageScreen('task-given-back', async () => current?.page ?? null, packet => packets.push(packet));
    lent.paint();
    await tick();
    const generation = (packets[0] as { generation: string }).generation;
    await viewer.receive({ type: 'ack', generation, frame: 1 });
    current = null;
    liveWindowSourcesChanged('task-given-back');
    await vi.waitFor(() => expect(lent.page.stopScreen).toHaveBeenCalledOnce());
    expect(packets.at(-1)).toMatchObject({ type: 'state', state: 'closed' });
    await expect(viewer.receive({ type: 'input', generation, frame: 1, sequence: 1, input: { kind: 'text', text: 'late' } }))
      .rejects.toMatchObject({ code: 'not-found' });
    expect(lent.page.input).not.toHaveBeenCalled();
    // The page goes on painting once it is let go: none of it reaches the viewer.
    const before = packets.length;
    lent.page.startScreen.mock.calls[0]![0]({ data: 'bGF0ZQ==', width: 1280, height: 720 });
    await tick();
    expect(packets).toHaveLength(before);
    // Said once, however often the task's sources change while it has no page.
    const said = packets.length;
    liveWindowSourcesChanged('task-given-back');
    await tick();
    expect(packets).toHaveLength(said);
    viewer.close();
  });

  it('the watch moves with the task: to another tab while the first stands, and past a closed page to the next', async () => {
    const first = fakePage(), second = fakePage(), third = fakePage();
    let current = first;
    const packets: ProjectionHostPacket[] = [];
    const shown: unknown[] = [];
    const viewer = await connectSessionAppPageScreen('task-moving', async surface => { shown.push(surface); return current.page; },
      packet => packets.push(packet));
    first.paint();
    await tick();
    const old = (packets[0] as { generation: string }).generation;
    await viewer.receive({ type: 'ack', generation: old, frame: 1 });
    await viewer.receive({ type: 'input', generation: old, frame: 1, sequence: 1, input: { kind: 'pointer', action: 'down', x: 0.5, y: 0.5, button: 'left' } });
    await viewer.control({ action: 'resize', width: 390, height: 700, scale: 2 });
    current = second;
    liveWindowSourcesChanged('task-moving');
    await vi.waitFor(() => expect(second.page.startScreen).toHaveBeenCalledOnce());
    // What was held is let go on the page it was held on, and the viewer is not told of an end between the two.
    await vi.waitFor(() => expect(first.page.stopScreen).toHaveBeenCalledOnce());
    expect(first.page.input.mock.calls.map(call => (call[1] as { type: string }).type)).toEqual(['mousePressed', 'mouseReleased']);
    expect(packets.filter(packet => packet.type === 'state' && packet.state === 'closed')).toEqual([]);
    expect(second.page.control).toHaveBeenCalledWith({ action: 'resize', width: 390, height: 700, scale: 2 });
    expect(shown).toContain(first.page);
    const moved = packets.findLast(packet => packet.type === 'state' && packet.state === 'connecting') as { generation: string };
    expect(moved.generation).not.toBe(old);
    // Input against the picture of the page left behind does not reach the new one.
    await expect(viewer.receive({ type: 'input', generation: old, frame: 1, sequence: 2, input: { kind: 'text', text: 'late' } })).rejects.toThrow();
    expect(second.page.input).not.toHaveBeenCalled();
    // The same page again is no move.
    liveWindowSourcesChanged('task-moving');
    await tick();
    expect(second.page.startScreen).toHaveBeenCalledOnce();

    second.page.isDestroyed = () => true;
    second.destroy();
    await tick();
    expect(packets.at(-1)).toMatchObject({ type: 'state', state: 'closed' });
    current = third;
    liveWindowSourcesChanged('task-moving');
    await vi.waitFor(() => expect(third.page.startScreen).toHaveBeenCalledOnce());
    third.paint();
    await tick();
    expect(packets.at(-1)).toMatchObject({ type: 'frame' });
    viewer.close();
    await tick();
    expect(third.page.stopScreen).toHaveBeenCalledOnce();
  });

});
