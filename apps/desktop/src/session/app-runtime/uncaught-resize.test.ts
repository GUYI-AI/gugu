// @vitest-environment jsdom
import { EXTENSION_API_VERSION } from '@shared/extensions/bridge-protocol';
import { JSDOM } from 'jsdom';
import { expect, it, vi } from 'vitest';

it('a resize notice is not an error of the App; what was thrown, and a message without an error object, still are', async () => {
  const reported: string[] = [];
  // The page's own window, as an App page has. On the shared one vitest listens for errors too, and takes a thrown one
  // for the run's unless it counted a listener of the test's; a worker's later files get a window that does not count.
  const page = new JSDOM('', { url: 'https://app.test/' }).window;
  vi.stubGlobal('window', page);
  (window as unknown as { __guguHost: unknown }).__guguHost = {
    apiVersion: EXTENSION_API_VERSION,
    reportError: async (message: string) => { reported.push(message); },
    onFilesChanged: () => () => undefined,
    appFiles: {},
  };
  await import('./gugu-entry');
  for (const init of [
    { error: null, message: 'ResizeObserver loop completed with undelivered notifications.', filename: 'gugu-ext://board/', lineno: 0 },
    { error: new Error('ResizeObserver loop of my own'), message: 'Uncaught Error', filename: 'gugu-ext://board/app.js', lineno: 7 },
    { error: null, message: 'Script error.', filename: '', lineno: 0 },
  ]) page.dispatchEvent(new page.ErrorEvent('error', init));
  // Reported in the order they came, so the last one being there means the first was let go.
  await vi.waitFor(() => expect(reported.at(-1)).toBe('Uncaught Script error.'));
  expect(reported).toEqual(['Uncaught Error: ResizeObserver loop of my own (app.js:7)', 'Uncaught Script error.']);
});
