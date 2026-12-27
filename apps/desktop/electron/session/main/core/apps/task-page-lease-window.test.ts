import { afterEach, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({ desktopTaskPage: vi.fn(), hold: vi.fn(() => () => {}) }));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn() } }));
vi.mock('./session-app-page-host', () => ({ desktopTaskPage: fake.desktopTaskPage, appSessionAppPages: { hold: fake.hold } }));

import { answerTaskPageLeaseRequest } from './task-page-lease-answers';
import { borrowTaskPageInWindow, type TaskPageLeaseRequest } from './task-page-lease-window';
import { takeBack } from '../lent-to-account';

/** The two halves joined as the window's link joins them: each request is answered in the order it was asked. */
const window = (request: TaskPageLeaseRequest) => answerTaskPageLeaseRequest(request, 'account-a');
const page = { appId: 'browser-use', sessionId: 'task', browserId: 'tab' };

function nativePage() {
  let say: (method: string, params: Record<string, unknown>) => void = () => {};
  let closed: (reason: string) => void = () => {};
  const signals: AbortSignal[] = [];
  const native = {
    title: 'Example', url: 'https://example.org/',
    protocol: {
      attached: false,
      send: vi.fn(async (method: string, _params?: unknown, _frame?: string, signal?: AbortSignal) => {
        signals.push(signal!);
        say('Page.frameNavigated', { by: method });
        return { ran: method };
      }),
      maintain: vi.fn(async () => 'maintained'),
      onMessage: (listener: typeof say) => { say = listener; return () => {}; },
      onClose: (listener: typeof closed) => { closed = listener; return () => {}; },
      close: vi.fn(),
    },
    cleanup: vi.fn(async () => {}),
    presentation: () => null,
    setActive: vi.fn(),
    release: vi.fn(),
  };
  fake.desktopTaskPage.mockResolvedValue(native);
  return { native, signals, say: (method: string) => say(method, {}), closeTab: () => closed('the browser tab was closed') };
}

afterEach(() => { takeBack(); vi.clearAllMocks(); });

it('works a page of the window from the account process, what it says arriving before the answer it came with', async () => {
  const { native, signals, say } = nativePage();
  const lease = await borrowTaskPageInWindow(window, page);
  expect([lease.title, lease.url]).toEqual(['Example', 'https://example.org/']);
  expect(fake.desktopTaskPage).toHaveBeenCalledWith('task', 'tab');
  expect(fake.hold).toHaveBeenCalledWith(expect.objectContaining({ id: lease.id, extensionId: 'browser-use', sessionId: 'task' }));
  const heard: string[] = [];
  lease.protocol.onMessage(method => heard.push(method));
  const call = new AbortController();

  const answer = await lease.protocol.send('Runtime.evaluate', {}, undefined, call.signal);
  expect(answer).toEqual({ ran: 'Runtime.evaluate' });
  expect(heard).toEqual(['Page.frameNavigated']);
  await lease.protocol.send('DOM.enable', {}, undefined, call.signal);
  // One signal for one call, ended when the call is.
  expect(signals[1]).toBe(signals[0]);
  call.abort();
  await vi.waitFor(() => expect(signals[0]!.aborted).toBe(true));

  say('Page.loadEventFired');
  await vi.waitFor(() => expect(heard.at(-1)).toBe('Page.loadEventFired'));

  lease.setActive(true);
  await lease.cleanup!();
  lease.protocol.close('Released by its App');
  lease.release();
  await vi.waitFor(() => expect(native.release).toHaveBeenCalledOnce());
  expect(native.setActive).toHaveBeenCalledWith(true);
  expect(native.protocol.close).toHaveBeenCalledOnce();
});

it('tells the account process when the tab is closed, and ends the lease when the account leaves the window', async () => {
  const tab = nativePage();
  const lease = await borrowTaskPageInWindow(window, page);
  const reasons: string[] = [];
  lease.protocol.onClose(reason => reasons.push(reason));
  tab.closeTab();
  await vi.waitFor(() => expect(reasons).toEqual(['the browser tab was closed']));
  await expect(lease.protocol.send('Runtime.evaluate')).rejects.toThrow('the browser tab was closed');

  const next = nativePage();
  const second = await borrowTaskPageInWindow(window, page);
  const ended: string[] = [];
  second.protocol.onClose(reason => ended.push(reason));
  takeBack('account-a');
  await vi.waitFor(() => expect(ended).toEqual(['The task page lease ended']));
  expect(next.native.release).toHaveBeenCalledOnce();
});
