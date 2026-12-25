import { EventEmitter } from 'node:events';
import type { BrowserWindow, WebContents } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { hostCatalog } from '../../../../../shared/host-localization';

const { boxes } = vi.hoisted(() => ({ boxes: [] as Array<{ options: { message: string; detail?: string; buttons: string[] }; press(button: number): void }> }));
vi.mock('electron', () => ({ dialog: { showMessageBox: (_host: unknown, options: (typeof boxes)[number]['options']) =>
  new Promise((resolve) => { boxes.push({ options, press: (response) => resolve({ response }) }); }) } }));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn() } }));
vi.mock('@main/core/host-copy', () => ({ sessionHostCopy: () => hostCatalog('en-US').sessionHost }));

import { wirePageDialogs } from './browser-page-dialogs';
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
      if (code.includes('referrerPolicy } = held')) page.again();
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
    expect(dialogs.leaving()).toBe(false);
  });

  it("waits for the agent that was told of it, though Electron has already closed the browser's own question", async () => {
    const { page, dialogs, contents, asks } = open(false);
    const go = vi.fn(asks);
    page.debugger.emit('message', {}, 'Page.javascriptDialogOpening', { type: 'beforeunload' });
    leavePage(contents, go);
    page.debugger.emit('message', {}, 'Page.javascriptDialogClosed', { result: false });
    await settle();
    expect(boxes).toHaveLength(0);
    expect(dialogs.leaving()).toBe(true);
    dialogs.answerLeaving(true);
    await settle();
    expect(go).toHaveBeenCalledTimes(2);
    expect(dialogs.leaving()).toBe(false);
  });
});
