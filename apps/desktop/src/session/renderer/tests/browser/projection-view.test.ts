import { afterEach, describe, expect, it, vi } from 'vitest';
import { page, cdp, userEvent } from 'vitest/browser';
import type { ProjectionHost } from '../../../app-runtime/projection-source';
import { type ProjectionHostPacket, type ProjectionViewerPacket } from '@shared/extensions/projection-protocol';
import { browserPageActionCaption, browserPageAskWords } from '@shared/browser-page-feedback';
import { installProjectionPresentation } from '../../../app-runtime/projection-presentation-view';
import { mountProjection } from '../../../app-runtime/projection-view';
import { colorOf, solid, videoSource } from './video-source';

let close: (() => Promise<void>) | undefined;
const sources: Array<ReturnType<typeof videoSource>> = [];
afterEach(async () => { await close?.(); close = undefined; for (const source of sources.splice(0)) source.close(); vi.restoreAllMocks(); document.body.replaceChildren(); });
async function setup(interactive = true, touch: 'page' | 'screen' | undefined = undefined, decorations = false, locale = 'en-US', more: Partial<Parameters<typeof mountProjection>[3]> = {}) {
  let hear: (watchId: string, packet: ProjectionHostPacket) => void = () => {};
  let watchId = '';
  const packets: ProjectionViewerPacket[] = [];
  let rejectInput: boolean | 'text' = false;
  let refuseInput = false;
  let watches = 0;
  let inputGate: Promise<void> | undefined;
  const host: ProjectionHost = {
    projection: {
      create: vi.fn(), publish: vi.fn(), close: vi.fn(), closed: vi.fn(), inputResult: vi.fn(),
      watch: async args => { watchId = args.watchId; watches++; }, unwatch: async () => {},
      send: async args => {
        packets.push(args.packet);
        video.heard(args.packet);
        if (args.packet.type === 'input') await inputGate;
        if (rejectInput && args.packet.type === 'input' && (rejectInput === true || args.packet.input.kind === rejectInput)) throw new Error('Native input unavailable');
        if (refuseInput && args.packet.type === 'input') return { status: 'rejected' as const, reason: 'Geometry changed' };
      },
    },
    onProjection: callback => { hear = callback; return () => {}; },
  };
  const root = document.createElement('div');
  root.style.cssText = 'width:400px;height:400px';
  document.body.append(root);
  const states: string[] = [];
  const painted: Array<{ sequence: number; width: number; height: number } | null> = [];
  const view = await mountProjection(host, root, 'source', { interactive, touch, ...more, ...(decorations ? { decorations: (page, phase) => browserPageActionCaption(locale, page, phase) } : {}), state: state => states.push(state), painted: frame => painted.push(frame) });
  close = view.close;
  const emit = (packet: ProjectionHostPacket) => hear(watchId, packet);
  const video = videoSource(emit);
  sources.push(video);
  let nextGeneration = 0;
  let sequence = 0;
  /** A new connection, and its first picture on screen. */
  const paint = async () => {
    const generation = String.fromCharCode(97 + nextGeneration++);
    const live = states.filter(state => state === 'live').length;
    await video.connect(generation);
    await video.draw({ sequence: ++sequence, width: 640, height: 480, mime: 'image/png', data: solid('black') });
    await vi.waitFor(() => expect(states.filter(state => state === 'live')).toHaveLength(live + 1));
  };
  return { root, packets, states, painted, emit, paint, view, video, watches: () => watches,
    holdInputs: () => { const gate = Promise.withResolvers<void>(); inputGate = gate.promise; return gate.resolve; },
    refuseInput: (value: boolean) => { refuseInput = value; }, rejectInput: (value: boolean | 'text' = true) => { rejectInput = value; }, input: root.querySelector('textarea')! };
}

describe('shared projection surface in Chromium', () => {
  it('draws what the page asks on the picture, sends the choice back, and keeps those presses off the page', async () => {
    const s = await setup();
    await s.paint();
    const answers = () => s.packets.filter(packet => packet.type === 'answer');
    const inputs = () => s.packets.filter(packet => packet.type === 'input').length;
    s.emit({ type: 'ask', generation: 'a', ask: { id: 'q1', kind: 'confirm', message: 'Delete it?', site: 'example.com' } });
    const dialog = s.root.querySelector<HTMLElement>('[role="alertdialog"]')!;
    expect(dialog.textContent).toContain('example.com');
    expect(dialog.textContent).toContain('Delete it?');
    const before = inputs();
    await userEvent.click(page.elementLocator([...dialog.querySelectorAll('button')].at(-1)!));
    expect(answers()).toEqual([{ type: 'answer', generation: 'a', id: 'q1', choice: 'ok' }]);
    expect(s.root.querySelector('[role="alertdialog"]')).toBeNull();
    expect(inputs()).toBe(before);

    s.emit({ type: 'ask', generation: 'a', ask: { id: 'q2', kind: 'alert', message: 'Saved', site: '' } });
    s.input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(answers().at(-1)).toMatchObject({ id: 'q2', choice: 'ok' });
    expect(inputs()).toBe(before);

    s.emit({ type: 'ask', generation: 'a', ask: { id: 'm1', kind: 'menu', items: [{ id: 'copy', text: 'words' }, { id: 'reload' }] } });
    const menu = s.root.querySelector<HTMLElement>('[role="menu"]')!;
    const rows = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    // The page's rows, then the picture of it, which only the viewer's computer can make.
    expect(rows).toHaveLength(3);
    await userEvent.click(page.elementLocator(rows[1]!));
    expect(answers().at(-1)).toMatchObject({ id: 'm1', choice: 'reload' });
    expect(inputs()).toBe(before);

    s.emit({ type: 'ask', generation: 'a', ask: { id: 'f1', kind: 'file' } });
    expect(s.root.querySelector('[role="alertdialog"], [role="menu"]')).toBeNull();
    expect(s.root.textContent).toContain(browserPageAskWords(document.documentElement.lang || navigator.language).file);
    s.emit({ type: 'ask', generation: 'a', ask: { id: 'q3', kind: 'confirm', message: 'Still?', site: '' } });
    s.emit({ type: 'ask', generation: 'a', ask: null });
    expect(s.root.querySelector('[role="alertdialog"]')).toBeNull();
    expect(answers()).toHaveLength(3);
  });
  it('keeps one pulse only while the projection action is running', () => {
    // Detached animations disappear from document.getAnimations() but can still wake every frame.
    const animate = vi.spyOn(Element.prototype, 'animate');
    const surface = document.body.appendChild(document.createElement('div'));
    const view = installProjectionPresentation(surface, () => 'Clicking');
    const frame = { sequence: 1, width: 640, height: 480, target: { id: 'page-1', revision: 1 } };
    const running = { frame, action: { id: 'call', label: 'Typing', phase: 'running' as const } };
    try {
      expect(animate).not.toHaveBeenCalled();
      for (const next of [{ ...running, action: { ...running.action, phase: 'done' as const } }, { frame }, null]) {
        view.update(running);
        const [pulse] = surface.getAnimations({ subtree: true });
        expect(pulse!.playState).toBe('running');
        view.update(running);
        expect(surface.getAnimations({ subtree: true })[0]).toBe(pulse);
        view.update(next);
        expect(pulse!.playState).toBe('idle');
      }
      view.update(running);
      const [last] = surface.getAnimations({ subtree: true });
      view.close();
      expect(last!.playState).toBe('idle');
      expect(animate).toHaveBeenCalledTimes(4);
    } finally { view.close(); }
  });
  it('keeps the same picture/input nodes while displaying only matched, passive App feedback', async () => {
    const s = await setup(false, undefined, true), image = s.root.querySelector('video'), input = s.input;
    const target = { id: 'window-7', revision: 1 };
    await s.video.connect('a', 'canonical-source');
    await s.video.draw({ sequence: 1, width: 640, height: 480, target, mime: 'image/png', data: solid('black') });
    const value = { frame: { sequence: 1, width: 640, height: 480, target }, targetLabel: 'Owned Editor',
      cursor: { x: 320, y: 240 }, action: { id: 'call-1', label: '正在点击', phase: 'running' as const } };
    s.emit({ type: 'presentation', sourceId: 'canonical-source', generation: 'a', revision: 1, presentation: value });
    await vi.waitFor(() => expect(s.root.querySelector('[data-projection-target]')?.textContent).toBe('Owned Editor'));
    const layer = s.root.querySelector('[data-projection-presentation]') as HTMLElement;
    expect(getComputedStyle(layer).pointerEvents).toBe('none');
    expect(s.root.querySelector('[data-projection-action]')?.textContent).toBe('正在点击');
    expect(s.root.querySelector('video')).toBe(image); expect(s.root.querySelector('textarea')).toBe(input);
    expect(s.watches()).toBe(1);
    s.emit({ type: 'presentation', sourceId: 'canonical-source', generation: 'a', revision: 2,
      presentation: { ...value, frame: { ...value.frame, target: { id: 'another-window', revision: 1 } } } });
    expect(layer.hidden).toBe(true);
    s.emit({ type: 'state', generation: 'a', state: 'closed' }); expect(layer.hidden).toBe(true);
    const legacy = await setup();
    expect(legacy.root.querySelector('[data-projection-presentation]')).toBeNull();
    await legacy.view.close(); await s.view.close();
  });
  it.each([['en-US', 'Clicking'], ['zh-CN', '正在点击']])('writes a page action in the viewer\'s language (%s)', async (locale, caption) => {
    const s = await setup(false, undefined, true, locale);
    const target = { id: 'page-1', revision: 1 }, frame = { sequence: 1, width: 640, height: 480, target };
    await s.video.connect('a', 'source');
    await s.video.draw({ ...frame, mime: 'image/png', data: solid('black') });
    s.emit({ type: 'presentation', sourceId: 'source', generation: 'a', revision: 1,
      presentation: { frame, action: { id: 'call-1', phase: 'running', page: 'click' } } });
    const shown = () => s.root.querySelector('[data-projection-action]')?.textContent;
    await vi.waitFor(() => expect(shown()).toBe(caption));
    // Words the producer wrote are shown as they came: an App's, or those of a computer that does not send action names yet.
    s.emit({ type: 'presentation', sourceId: 'source', generation: 'a', revision: 2,
      presentation: { frame, action: { id: 'call-2', label: 'Sorting the table', phase: 'running' } } });
    await vi.waitFor(() => expect(shown()).toBe('Sorting the table'));
    await s.view.close();
  });
  it('keeps real two-finger viewing and moved touches local, and sends a stationary touch only after release', async () => {
    await page.viewport(600, 700);
    const s = await setup(true, 'screen'); await s.paint();
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', touchPoints: Array<{ x: number; y: number; id: number }>) => cdp().send('Input.dispatchTouchEvent', { type, touchPoints });
    await touch('touchStart', [{ x: 100, y: 150, id: 1 }]);
    expect(s.packets.filter(packet => packet.type === 'input')).toEqual([]);
    await touch('touchStart', [{ x: 100, y: 150, id: 1 }, { x: 260, y: 250, id: 2 }]);
    await touch('touchMove', [{ x: 80, y: 130, id: 1 }, { x: 290, y: 280, id: 2 }]);
    await touch('touchEnd', []);
    expect(s.packets.filter(packet => packet.type === 'input')).toEqual([]);
    // A second finger in the letterbox still belongs to the same local gesture, in either order.
    for (const outsideFirst of [false, true]) {
      const first = { x: 130, y: outsideFirst ? 20 : 150, id: 1 };
      const second = { x: 260, y: outsideFirst ? 150 : 20, id: 2 };
      await touch('touchStart', [first]); await touch('touchStart', [first, second]); await touch('touchEnd', []);
      expect(s.packets.filter(packet => packet.type === 'input')).toEqual([]);
    }
    await touch('touchStart', [{ x: 130, y: 150, id: 1 }]);
    await touch('touchMove', [{ x: 160, y: 190, id: 1 }]); await touch('touchEnd', []);
    expect(s.packets.filter(packet => packet.type === 'input')).toEqual([]);
    await touch('touchStart', [{ x: 150, y: 150, id: 1 }]);
    expect(s.packets.filter(packet => packet.type === 'input')).toEqual([]);
    await touch('touchEnd', []);
    await vi.waitFor(() => expect(s.packets.filter(packet => packet.type === 'input')).toHaveLength(2));
    expect(s.packets.filter(packet => packet.type === 'input').map(packet => packet.input)).toEqual([
      expect.objectContaining({ kind: 'pointer', action: 'down' }), expect.objectContaining({ kind: 'pointer', action: 'up' }),
    ]);
  });
  it('on a web page a finger scrolls, two zoom here only, a held finger right-clicks or drags and a second tap double-clicks', async () => {
    await page.viewport(600, 700);
    const s = await setup(true, 'page'); await s.paint();
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', touchPoints: Array<{ x: number; y: number; id: number }>) => cdp().send('Input.dispatchTouchEvent', { type, touchPoints });
    const sent = () => s.packets.flatMap(packet => packet.type === 'input' ? [packet.input] : []);
    const image = s.root.querySelector('video')!;
    // A swipe up over the picture (400 wide, 640 page pixels across) scrolls the page down, pressing nothing.
    await touch('touchStart', [{ x: 200, y: 250, id: 1 }]);
    await touch('touchMove', [{ x: 200, y: 200, id: 1 }]);
    await touch('touchEnd', []);
    await vi.waitFor(() => expect(sent().length).toBeGreaterThan(0));
    expect(sent()).toEqual([expect.objectContaining({ kind: 'wheel', deltaX: 0 })]);
    expect((sent()[0] as { deltaY: number }).deltaY).toBeCloseTo(80, 0);
    s.packets.length = 0;

    await touch('touchStart', [{ x: 150, y: 200, id: 1 }, { x: 250, y: 200, id: 2 }]);
    await touch('touchMove', [{ x: 100, y: 200, id: 1 }, { x: 300, y: 200, id: 2 }]);
    await touch('touchEnd', []);
    expect(sent()).toEqual([]);
    expect(image.getBoundingClientRect().width).toBeCloseTo(800, 0);
    // Zoomed in, a finger first moves the picture, and only what is left at its edge scrolls the page.
    await touch('touchStart', [{ x: 200, y: 200, id: 1 }]);
    await touch('touchMove', [{ x: 260, y: 200, id: 1 }]);
    await touch('touchEnd', []);
    expect(sent()).toEqual([]);
    expect(image.getBoundingClientRect().left).toBeCloseTo(-140 + s.root.getBoundingClientRect().left, 0);
    await touch('touchStart', [{ x: 200, y: 200, id: 1 }]);
    await touch('touchMove', [{ x: 400, y: 200, id: 1 }]);
    await touch('touchEnd', []);
    await vi.waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]).toMatchObject({ kind: 'wheel' });
    expect((sent()[0] as { deltaX: number }).deltaX).toBeLessThan(0);
    s.packets.length = 0;

    for (let tap = 0; tap < 2; tap++) { await touch('touchStart', [{ x: 200, y: 200, id: 1 }]); await touch('touchEnd', []); }
    await vi.waitFor(() => expect(sent()).toHaveLength(4));
    expect(sent().map(input => input.kind === 'pointer' && [input.action, input.button, input.clicks ?? 1]))
      .toEqual([['down', 'left', 1], ['up', 'left', 1], ['down', 'left', 2], ['up', 'left', 2]]);
    s.packets.length = 0;
    // Held in place and lifted: a right click, sent when the finger leaves.
    const held = () => new Promise(resolve => setTimeout(resolve, 700));
    await touch('touchStart', [{ x: 120, y: 160, id: 1 }]);
    await held();
    expect(sent()).toEqual([]);
    await touch('touchEnd', []);
    await vi.waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()).toEqual([expect.objectContaining({ kind: 'pointer', action: 'down', button: 'right' }),
      expect.objectContaining({ kind: 'pointer', action: 'up', button: 'right' })]);
    s.packets.length = 0;
    // Held, then moved: the page is dragged, neither scrolled nor asked for its menu, and a second finger lets go.
    const dragged = () => sent().map(input => input.kind === 'pointer' && [input.action, input.button]);
    await touch('touchStart', [{ x: 120, y: 160, id: 1 }]);
    await held();
    await touch('touchMove', [{ x: 180, y: 220, id: 1 }]);
    await touch('touchEnd', []);
    await vi.waitFor(() => expect(dragged()).toEqual([['down', 'left'], ['move', 'left'], ['up', 'left']]));
    const [down, , up] = sent() as Array<{ x: number; y: number }>;
    expect(up!.x).toBeGreaterThan(down!.x);
    expect(up!.y).toBeGreaterThan(down!.y);
    s.packets.length = 0;
    await touch('touchStart', [{ x: 120, y: 160, id: 1 }]);
    await held();
    await touch('touchMove', [{ x: 180, y: 220, id: 1 }]);
    await touch('touchStart', [{ x: 180, y: 220, id: 1 }, { x: 260, y: 250, id: 2 }]);
    await vi.waitFor(() => expect(dragged()).toEqual([['down', 'left'], ['move', 'left'], ['up', 'left']]));
    await touch('touchEnd', []);
    expect(dragged()).toHaveLength(3);
  });
  it('counts a double click, keeps the host\'s own keys from the page, and puts what the page gave up on this clipboard', async () => {
    const own = vi.fn();
    const s = await setup(true, undefined, false, 'en-US', { shortcut: event => event.key === 'F5' ? own : null });
    await s.paint();
    const sent = () => s.packets.flatMap(packet => packet.type === 'input' ? [packet.input] : []);
    const at = page.elementLocator(s.root.querySelector('video')!);
    await userEvent.dblClick(at);
    await vi.waitFor(() => expect(sent().filter(input => input.kind === 'pointer' && input.action === 'up')).toHaveLength(2));
    expect(sent().flatMap(input => input.kind === 'pointer' && input.action !== 'move' ? [input.clicks ?? 1] : [])).toEqual([1, 1, 2, 2]);
    s.packets.length = 0;
    for (const type of ['keydown', 'keyup']) s.input.dispatchEvent(new KeyboardEvent(type, { key: 'F5', bubbles: true, cancelable: true }));
    expect(own).toHaveBeenCalledOnce();
    expect(sent()).toEqual([]);
    const written = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    s.emit({ type: 'ask', generation: 'a', ask: { id: 'c1', kind: 'copy', text: 'taken' } });
    expect(written).toHaveBeenCalledExactlyOnceWith('taken');
    expect(s.root.querySelector('[data-projection-ask]')).toBeNull();
  });
  it('plays each new picture and tells its source which one is on screen', async () => {
    const s = await setup(), video = s.root.querySelector('video')!;
    await s.video.connect('a');
    const send = (sequence: number, color: string) => s.video.draw({ sequence, width: 640, height: 480, mime: 'image/png', data: solid(color) });
    await send(1, 'red');
    await vi.waitFor(() => { expect(colorOf(video)).toBe('red'); expect(s.video.shown).toContain(1); });
    await send(2, 'blue');
    await vi.waitFor(() => { expect(colorOf(video)).toBe('blue'); expect(s.video.shown).toContain(2); });
    expect(s.video.shown).toEqual([1, 2]);
    expect(s.painted.flatMap(frame => frame ? [frame.sequence] : [])).toEqual([1, 2]);
  });
  it('keeps a thumbnail read-only, admits enlarged input, then freezes the last picture without receiving new frames', async () => {
    const s = await setup(false); await s.paint();
    const image = s.root.querySelector('video')!;
    await s.video.draw({ sequence: 2, width: 640, height: 480, mime: 'image/png', data: solid('red') });
    await vi.waitFor(() => expect(s.painted.at(-1)?.sequence).toBe(2));
    expect(s.input.disabled).toBe(true);
    image.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 100, clientY: 100 }));
    expect(s.packets.filter(packet => packet.type === 'input')).toEqual([]);
    s.view.setInteractive(true); expect(s.input.disabled).toBe(false);
    await page.elementLocator(image).click();
    expect(s.packets.some(packet => packet.type === 'input')).toBe(true);
    s.input.focus();
    await s.view.freeze();
    expect(s.input.disabled).toBe(false); expect(document.activeElement).toBe(s.input);
    expect(image.isConnected).toBe(true); expect(colorOf(image)).toBe('red');
    const count = s.packets.length;
    await s.video.draw({ sequence: 3, width: 640, height: 480, mime: 'image/png', data: solid('blue') });
    await new Promise(resolve => setTimeout(resolve, 300));
    s.view.setInteractive(true);
    s.input.dispatchEvent(new InputEvent('input', { data: 'late' }));
    expect(s.packets).toHaveLength(count); expect(colorOf(image)).toBe('red');
    await s.view.close(); expect(image.isConnected).toBe(false);
  });

  it('holds the last picture when the connection breaks, lets go of what it held and sends nothing', async () => {
    const s = await setup();
    await s.paint();
    s.input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', code: 'ShiftLeft', bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(s.packets.some(packet => packet.type === 'input')).toBe(true));
    const element = s.root.querySelector('video')!;
    const sent = s.packets.length;
    s.video.drop();
    await vi.waitFor(() => expect(s.states.at(-1)).toBe('connecting'), { timeout: 30_000 });
    expect(s.packets.slice(sent).filter(packet => packet.type !== 'peer')).toEqual([{ type: 'release', generation: 'a' }]);
    expect(colorOf(element)).toBe('black');
    s.input.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', code: 'KeyA', bubbles: true, cancelable: true }));
    expect(s.packets.filter(packet => packet.type === 'input')).toHaveLength(1);
  }, 45_000);

  it('is live once the picture is shown, maps the real letterboxed picture, and sends nothing while not connected', async () => {
    const s = await setup();
    expect(s.packets).toEqual([]);
    await s.paint();
    await vi.waitFor(() => expect(s.video.shown).toEqual([1]));
    expect(s.painted.at(-1)).toEqual({ sequence: 1, width: 640, height: 480 });
    await page.elementLocator(s.root.querySelector('video')!).click({ position: { x: 200, y: 200 } });
    for (const action of ['down', 'up']) {
      const pointer = s.packets.find(p => p.type === 'input' && p.input.kind === 'pointer' && p.input.action === action);
      if (pointer?.type !== 'input' || pointer.input.kind !== 'pointer') throw new Error(`No ${action}`);
      expect(pointer.input.x).toBeCloseTo(0.5, 4);
      expect(pointer.input.y).toBeCloseTo(0.5, 4);
    }
    await page.elementLocator(s.root.querySelector('video')!).click({ position: { x: 100, y: 100 } });
    const offCenter = s.packets.findLast(p => p.type === 'input' && p.input.kind === 'pointer' && p.input.action === 'down');
    if (offCenter?.type !== 'input' || offCenter.input.kind !== 'pointer') throw new Error('No off-center click');
    expect(offCenter.input.x).toBeCloseTo(0.25, 4);
    expect(offCenter.input.y).toBeCloseTo(1 / 6, 4);
    s.emit({ type: 'state', generation: 'a', state: 'closed' });
    expect(s.painted.at(-1)).toBeNull();
    const count = s.packets.length;
    s.input.value = 'late';
    s.input.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: 'late' }));
    expect(s.packets).toHaveLength(count);
  });

  it('commits IME and paste once, without forwarding the local paste shortcut', async () => {
    const s = await setup();
    await s.paint();
    s.input.dispatchEvent(new CompositionEvent('compositionstart'));
    s.input.value = '中文';
    s.input.dispatchEvent(new InputEvent('input', { inputType: 'insertCompositionText', data: '中文', isComposing: true }));
    s.input.dispatchEvent(new CompositionEvent('compositionend', { data: '中文' }));
    // A browser may deliver the final input after compositionend, with the same committed value.
    s.input.value = '中文';
    s.input.dispatchEvent(new InputEvent('input', { inputType: 'insertFromComposition', data: '中文' }));
    s.input.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', ctrlKey: true }));
    const clipboard = new DataTransfer();
    clipboard.setData('text/plain', '粘贴\n第二行');
    s.input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: clipboard, cancelable: true }));
    s.input.dispatchEvent(new KeyboardEvent('keyup', { key: 'v', ctrlKey: true }));
    await vi.waitFor(() => expect(s.packets.filter(p => p.type === 'input')).toHaveLength(2));
    // The composition is announced as it starts, ahead of its text.
    expect(s.packets.findIndex(p => p.type === 'compose')).toBeGreaterThan(-1);
    expect(s.packets.findIndex(p => p.type === 'compose')).toBeLessThan(s.packets.findIndex(p => p.type === 'input'));
    const inputs = s.packets.filter(p => p.type === 'input').map(p => p.input);
    expect(inputs).toEqual([{ kind: 'text', text: '中文', source: 'ime' }, { kind: 'text', text: '粘贴\n第二行', source: 'paste' }]);
    expect(s.input.value).toBe('');
  });

  it.each([['the screen is put away', () => { vi.spyOn(document, 'hidden', 'get').mockReturnValue(true); document.dispatchEvent(new Event('visibilitychange')); }],
    ['the page is left', () => { window.dispatchEvent(new PageTransitionEvent('pagehide')); }]])('hands the source back when %s', async (_, leave) => {
    const s = await setup(); await s.paint(); s.input.focus();
    s.input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift' }));
    leave();
    expect(s.packets.filter(packet => packet.type === 'release')).toEqual([{ type: 'release', generation: 'a' }]);
  });
  it('focus loss hands the source back once and keeps the picture', async () => {
    const s = await setup();
    await s.paint();
    s.input.focus();
    s.input.blur();
    // Nothing was sent from here, so there is nothing to hand back.
    expect(s.packets.filter(packet => packet.type === 'release')).toEqual([]);
    s.input.focus();
    s.input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift' }));
    s.input.blur();
    window.dispatchEvent(new FocusEvent('blur'));
    expect(s.packets.filter(packet => packet.type === 'release')).toEqual([{ type: 'release', generation: 'a' }]);
    expect(s.watches()).toBe(1);
    expect(s.input.disabled).toBe(false);
  });

  it('retains unconfirmed text without replay and accepts new input after a fresh generation', async () => {
    const s = await setup();
    await s.paint();
    s.rejectInput();
    s.input.value = '不能丢的草稿';
    s.input.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: s.input.value }));
    await vi.waitFor(() => expect(s.states).toContain('input-paused'));
    expect(s.view.pendingText()).toEqual([expect.objectContaining({ text: '不能丢的草稿', state: 'unconfirmed' })]);
    await s.paint();
    expect(s.states.at(-1)).toBe('live');
    expect(s.packets.filter(p => p.type === 'input')).toHaveLength(1);
    expect(s.view.pendingText()).toEqual([expect.objectContaining({ text: '不能丢的草稿', state: 'unconfirmed' })]);
    s.rejectInput(false);
    s.input.value = '新输入';
    s.input.dispatchEvent(new InputEvent('input'));
    await vi.waitFor(() => expect(s.packets.filter(p => p.type === 'input')).toHaveLength(2));
    s.view.discardPendingText(s.view.pendingText()[0]!.id);
    await vi.waitFor(() => expect(s.view.pendingText()).toEqual([]));
  });
  it('rejects only the oversized or refused input and preserves text explicitly as not sent', async () => {
    const s = await setup(); await s.paint();
    s.input.value = 'x'.repeat(64 * 1024 + 1); s.input.dispatchEvent(new InputEvent('input'));
    await vi.waitFor(() => expect(s.view.pendingText()[0]?.state).toBe('not-sent'));
    expect(s.input.disabled).toBe(false);
    expect(s.packets.filter(p => p.type === 'input')).toHaveLength(0);
    s.view.discardPendingText(s.view.pendingText()[0]!.id);
    s.refuseInput(true); s.input.value = 'refused'; s.input.dispatchEvent(new InputEvent('input'));
    await vi.waitFor(() => expect(s.view.pendingText()[0]?.state).toBe('not-sent'));
    expect(s.input.disabled).toBe(false);
    s.refuseInput(false); s.input.value = 'valid'; s.input.dispatchEvent(new InputEvent('input'));
    await vi.waitFor(() => expect(s.packets.filter(p => p.type === 'input')).toHaveLength(2));
    await vi.waitFor(() => expect(s.view.pendingText()).toEqual([expect.objectContaining({ text: 'refused', state: 'not-sent' })]));
  });

  it.each([
    ['before the first picture', async () => {}, 'was not sent'],
    ['after the source closed', async (s: Awaited<ReturnType<typeof setup>>) => { await s.paint(); s.emit({ type: 'state', generation: 'a', state: 'closed' }); }, 'was not sent'],
    ['after an input whose outcome is unknown', async (s: Awaited<ReturnType<typeof setup>>) => { await s.paint(); s.rejectInput('text'); }, 'may not have arrived'],
    ['when the source refuses it', async (s: Awaited<ReturnType<typeof setup>>) => { await s.paint(); s.refuseInput(true); }, 'was not sent'],
    ['after the picture was frozen', async (s: Awaited<ReturnType<typeof setup>>) => { await s.paint(); await s.view.freeze(); }, 'was not sent'],
  ])('keeps the keyboard and says why typing did not arrive %s', async (_, arrange, words) => {
    const s = await setup();
    const elsewhere = document.createElement('button'); document.body.prepend(elsewhere);
    await arrange(s);
    elsewhere.focus();
    await page.elementLocator(s.root.querySelector('video')!).click({ position: { x: 200, y: 200 }, force: true });
    expect(document.activeElement).toBe(s.input);
    await userEvent.keyboard('a');
    const notice = s.root.querySelector<HTMLElement>('[data-projection-notice]')!;
    await vi.waitFor(() => { expect(notice.hidden).toBe(false); expect(notice.textContent).toContain(words); });
    expect(s.input.disabled).toBe(false);
    expect(document.activeElement).toBe(s.input);
  });

  it('lets AltGr commit its printable text without a Ctrl+Alt shortcut', async () => {
    const s = await setup(); await s.paint();
    const key = new KeyboardEvent('keydown', { key: '€', ctrlKey: true, altKey: true, modifierAltGraph: true, cancelable: true });
    s.input.dispatchEvent(key); expect(key.defaultPrevented).toBe(false);
    s.input.value = '€'; s.input.dispatchEvent(new InputEvent('input', { data: '€' }));
    s.input.dispatchEvent(new KeyboardEvent('keyup', { key: '€', ctrlKey: true, altKey: true, modifierAltGraph: true }));
    await vi.waitFor(() => expect(s.packets.filter(p => p.type === 'input')).toHaveLength(1));
    expect(s.packets.filter(p => p.type === 'input').map(p => p.input)).toEqual([{ kind: 'text', text: '€', source: 'typing' }]);
  });

  it('keeps an explicitly discarded unconfirmed record cleared when its late outcome arrives', async () => {
    const s = await setup(); await s.paint(); const finish = s.holdInputs(); s.rejectInput();
    s.input.value = 'discard this record'; s.input.dispatchEvent(new InputEvent('input'));
    await vi.waitFor(() => expect(s.view.pendingText()[0]?.state).toBe('unconfirmed'));
    s.view.discardPendingText(s.view.pendingText()[0]!.id); finish();
    await vi.waitFor(() => expect(s.states).toContain('input-paused'));
    expect(s.view.pendingText()).toEqual([]);
    await s.paint(); expect(s.packets.filter(p => p.type === 'input')).toHaveLength(1);
  });

});
