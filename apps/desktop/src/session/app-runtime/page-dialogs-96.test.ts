// @vitest-environment jsdom
import { EXTENSION_API_VERSION } from '@shared/extensions/bridge-protocol';
import { JSDOM } from 'jsdom';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { noPageDialog } from '@shared/extensions/app-runtime-protocol';

/**
 * 摩擦单 F96: an App page has no `alert` / `confirm` / `prompt`. The runtime — the first script of every App page, on
 * the desktop and in the phone's frame — makes each throw what to do instead, the sentence `app_install` says of a
 * bundle that calls one; a call from a click is the App's error, recorded like any other; an App's own `alert` is its own.
 * (Control: the parent commit, where the page keeps the browser's own and nothing is recorded.)
 */

const reported: string[] = [];

beforeAll(async () => {
  // The page's own window, as an App page has: the runtime fixes `window.gugu` there for good and listens on it.
  vi.stubGlobal('window', new JSDOM('', { url: 'https://app.test/' }).window);
  (window as unknown as { __guguHost: unknown }).__guguHost = {
    apiVersion: EXTENSION_API_VERSION,
    reportError: async (message: string) => {
      reported.push(message);
    },
    onFilesChanged: () => () => undefined,
    appFiles: {},
  };
  await import('./gugu-entry');
});

describe('no page dialogs in an App page (摩擦单 F96)', () => {
  it('alert, confirm and prompt throw what to do instead, pointing at the guide', () => {
    expect(() => window.alert('saved')).toThrow(noPageDialog('alert'));
    expect(() => window.confirm('delete?')).toThrow(noPageDialog('confirm'));
    expect(() => window.prompt('name?')).toThrow(noPageDialog('prompt'));
    expect(noPageDialog('confirm')).toContain('use gugu.modal.open({ entry, title }) (guide: apps/ui/menus)');
  });

  it('an App’s own `alert` (a toast of its own) is its own: only the dialog that stops the page is gone', () => {
    const shown: string[] = [];
    window.alert = (message?: unknown) => void shown.push(String(message));
    window.alert('saved');
    expect(shown).toEqual(['saved']);
  });
});
