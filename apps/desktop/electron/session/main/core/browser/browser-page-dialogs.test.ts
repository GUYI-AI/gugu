import { EventEmitter } from 'node:events';
import type { BrowserWindow, WebContents } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { hostCatalog } from '../../../../../shared/host-localization';

const { boxes } = vi.hoisted(() => ({ boxes: [] as Array<{ options: { message: string; detail?: string; buttons: string[]; signal?: AbortSignal }; press(button: number): void }> }));
vi.mock('electron', () => ({ dialog: { showMessageBox: (_host: unknown, options: (typeof boxes)[number]['options']) =>
  new Promise((resolve) => { boxes.push({ options, press: (response) => resolve({ response }) }); }) } }));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn() } }));
vi.mock('@main/core/host-copy', () => ({ sessionHostCopy: () => hostCatalog('en-US').sessionHost }));
const remote = vi.hoisted(() => ({ ask: null as null | (() => () => void) }));
vi.mock('./page-remote-hand', () => ({ askRemotePerson: () => remote.ask?.() ?? null }));

import { wirePageDialogs } from './browser-page-dialogs';
import { borrowDebugger } from './page-debugger';
import { leavePage } from './page-leaving';

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
const host = { isDestroyed: () => false } as BrowserWindow;

/** A page with something unsaved. `from` is what the page itself knows of the step it asked about. */
function open(onScreen = true) {
  const page = Object.assign(new EventEmitter(), {
    debugger: new EventEmitter(),
    isDestroyed: () => false,
    from: 'app' as 'app' | 'page' | '',
    /** What the page does when it is told to do its own step again. */
    again: vi.fn(),
    executeJavaScriptInIsolatedWorld: async (_world: number, [{ code }]: [{ code: string }]) => {
      if (code.includes('globalThis.leaving?.step')) return page.from;
      if (code.includes('referrerPolicy } = held')) page.again(code);
      return undefined;
    },
  });
  page.on('-run-dialog', () => {}).on('-cancel-dialogs', () => {});
  const dialogs = wirePageDialogs(page as unknown as WebContents, { onScreen: () => onScreen, host: () => host });
  const contents = page as unknown as WebContents;
  /** Whether the page was let go. */
  const asks = () => { const preventDefault = vi.fn(); page.emit('will-prevent-unload', { preventDefault }); return preventDefault.mock.calls.length === 1; };
  return { page, dialogs, contents, asks, starts: (isSameDocument = false) => page.emit('did-start-navigation', { isMainFrame: true, isSameDocument }) };
}

describe('a page that asks before it is left', () => {
  beforeEach(() => { boxes.length = 0; });

  it('stays and asks its person, then does the same step again and lets only that one through', async () => {
    const { contents, asks, starts } = open();
    const went: boolean[] = [];
    const go = vi.fn(() => { went.push(asks()); if (went.at(-1)) starts(); });
    leavePage(contents, go);
    await settle();
    expect(went).toEqual([false]);
    expect(boxes[0]!.options).toMatchObject({ message: 'Leave site?', detail: 'Changes you made may not be saved.', buttons: ['Leave', 'Cancel'] });
    boxes[0]!.press(0);
    await settle();
    expect(went).toEqual([false, true]);
    expect(asks()).toBe(false);
  });

  it('stays when the person cancels', async () => {
    const { contents, asks } = open();
    const go = vi.fn(asks);
    leavePage(contents, go);
    await settle();
    boxes[0]!.press(1);
    await settle();
    expect(go).toHaveBeenCalledTimes(1);
  });

  it("does the page's own step again in the page, not an older one of the app", async () => {
    const { page, contents, asks } = open();
    const older = vi.fn();
    leavePage(contents, older);
    page.from = 'page';
    asks();
    await settle();
    boxes[0]!.press(0);
    await settle();
    expect(page.again).toHaveBeenCalledTimes(1);
    expect(older).toHaveBeenCalledTimes(1);
  });

  describe('the step the page does again', () => {
    /** Runs what the page was told, with `held` as what it had kept of its step. */
    async function redo(held: object) {
      const { page, asks } = open();
      page.from = 'page';
      asks();
      await settle();
      boxes[0]!.press(0);
      await settle();
      const made: Array<Record<string, unknown>> = [], went: string[] = [];
      const make = (tag: string) => { const el = { tag, append() {}, remove() {}, click: () => went.push(tag) }; made.push(el); return el; };
      const location = { replace: () => went.push('replace'), reload: () => went.push('reload') };
      const form = { prototype: { submit: () => went.push('form') } };
      new Function('held', 'document', 'location', 'HTMLFormElement', page.again.mock.calls[0]![0] as string)(
        held, { createElement: make, documentElement: { append() {} } }, location, form);
      return { made, went };
    }

    it('stays in this tab when the page opens its links in a new one', async () => {
      const link = await redo({ url: 'https://a.test/next', type: 'push' });
      expect(link).toMatchObject({ went: ['a'], made: [{ tag: 'a', target: '_self' }] });
      boxes.length = 0;
      const form = await redo({ url: 'https://a.test/next', type: 'push', formData: [] });
      expect(form).toMatchObject({ went: ['form'], made: [{ tag: 'form', target: '_self' }] });
    });

    it('reloads a page whose address has a # in it', async () => {
      expect((await redo({ url: 'https://a.test/page#part', type: 'reload' })).went).toEqual(['reload']);
    });
  });

  it('forgets a step of the app that stayed inside the page', async () => {
    const { contents, asks, starts } = open();
    leavePage(contents, vi.fn());
    starts(true);
    asks();
    await settle();
    expect(boxes).toHaveLength(0);
  });

  it('asks again next time when the allowed step led nowhere', async () => {
    const { page, asks } = open();
    page.from = 'page';
    asks();
    await settle();
    boxes[0]!.press(0);
    await settle();
    expect(page.again).toHaveBeenCalledTimes(1);
    expect(asks()).toBe(false);
    await settle();
    expect(boxes).toHaveLength(2);
  });

  it('asks again next time when the allowed step failed', async () => {
    const { contents, asks } = open();
    const go = vi.fn(() => { if (go.mock.calls.length > 1) throw new Error('gone'); asks(); });
    leavePage(contents, go);
    await settle();
    boxes[0]!.press(0);
    await settle();
    expect(asks()).toBe(false);
  });

  it('says nothing when a frame inside the page asks for itself, and stays', async () => {
    const { page, dialogs, asks } = open();
    page.from = '';
    expect(asks()).toBe(false);
    await settle();
    expect(boxes).toHaveLength(0);
    expect(dialogs.waiting()).toBeUndefined();
  });

  it("waits for the agent that was told of it, though Electron has already closed the browser's own question", async () => {
    const { page, dialogs, contents, asks } = open(false);
    const go = vi.fn(asks);
    page.debugger.emit('message', {}, 'Page.javascriptDialogOpening', { type: 'beforeunload' });
    leavePage(contents, go);
    page.debugger.emit('message', {}, 'Page.javascriptDialogClosed', { result: false });
    await settle();
    expect(boxes).toHaveLength(0);
    expect(dialogs.waiting()).toBe('beforeunload ""');
    dialogs.answer(true);
    await settle();
    expect(go).toHaveBeenCalledTimes(2);
    expect(dialogs.waiting()).toBeUndefined();
  });
});

describe('a dialog on the page its person is looking at', () => {
  beforeEach(() => { boxes.length = 0; });

  it.each([
    ['https://shop.example.com', 'shop.example.com says'],
    ['http://localhost:5173', 'localhost:5173 says'],
    ['null', 'This page says'],
    ['gugu-preview://abc', 'This page says'],
  ])('says whose words it shows (%s)', (origin, heading) => {
    const { page } = open();
    page.emit('-run-dialog', { dialogType: 'alert', messageText: 'Sign in again', frame: { origin } }, vi.fn());
    expect(boxes[0]!.options).toMatchObject({ message: heading, detail: 'Sign in again' });
  });

  it.each([['alert', 'Saved'], ['confirm', 'Say "yes"']] as const)('is told and answered from outside (%s), and leaves the screen', async (dialogType, messageText) => {
    const { page, dialogs } = open();
    const callback = vi.fn();
    page.emit('-run-dialog', { dialogType, messageText }, callback);
    expect(dialogs.waiting()).toBe(`${dialogType} ${JSON.stringify(messageText)}`);
    expect(boxes[0]!.options.signal!.aborted).toBe(false);
    dialogs.answer(true);
    expect(callback.mock.calls).toEqual([[true, '']]);
    expect(boxes[0]!.options.signal!.aborted).toBe(true);
    expect(dialogs.waiting()).toBeUndefined();
  });

  it('is nobody else\'s to answer once the person has', async () => {
    const { page, dialogs } = open();
    const callback = vi.fn();
    page.emit('-run-dialog', { dialogType: 'confirm', messageText: 'Sure?' }, callback);
    boxes[0]!.press(1);
    await settle();
    expect(dialogs.waiting()).toBeUndefined();
    dialogs.answer(true);
    expect(callback.mock.calls).toEqual([[false, '']]);
  });

  it('does not hold the page off screen: an alert kept for its person is already answered', () => {
    const { page, dialogs } = open(false);
    const callback = vi.fn();
    page.emit('-run-dialog', { dialogType: 'alert', messageText: 'Saved' }, callback);
    expect(callback.mock.calls).toEqual([[true, '']]);
    expect(dialogs.waiting()).toBeUndefined();
  });
});

describe('a dialog while another computer watches the page', () => {
  beforeEach(() => { boxes.length = 0; remote.ask = null; });

  it('is not taken for the agent\'s when the debugger hearing of it is only borrowed', () => {
    const { page } = open(false);
    let attached = false;
    Object.assign(page.debugger, { isAttached: () => attached, attach: () => { attached = true; }, detach: () => { attached = false; } });
    borrowDebugger(page.debugger as never);
    page.debugger.emit('message', {}, 'Page.javascriptDialogOpening', { type: 'alert' });
    const callback = vi.fn();
    page.emit('-run-dialog', { dialogType: 'alert', messageText: 'Saved' }, callback);
    // Nobody will answer through that debugger: off screen, the alert is kept for its person as any other.
    expect(callback.mock.calls).toEqual([[true, '']]);
  });

  it('stays with the viewer it went to when a debugger lets go', () => {
    remote.ask = () => () => {};
    const { page, dialogs } = open(false);
    const callback = vi.fn();
    page.emit('-run-dialog', { dialogType: 'confirm', messageText: 'Sure?' }, callback);
    page.debugger.emit('detach');
    expect(callback).not.toHaveBeenCalled();
    expect(dialogs.waiting()).toBe('confirm "Sure?"');
  });
});
