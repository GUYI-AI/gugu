import { expect, it } from 'vitest';
import { validateAppWebviewAttach } from './webview';

it('admits an App’s page only with the storage of the account shown', () => {
  const attach = (partition: string, account: string | null) =>
    validateAppWebviewAttach({ partition, src: 'gugu-ext://notes/index.html' }, new Set(['notes']), account).ok;
  expect(attach('persist:gugu-extension-a.notes', 'a')).toBe(true);
  expect(attach('persist:gugu-extension-notes', null)).toBe(true);
  expect(['persist:gugu-extension-b.notes', 'persist:gugu-extension-notes', 'persist:gugu-extension-a.b.notes'].map(partition => attach(partition, 'a'))).toEqual([false, false, false]);
});
