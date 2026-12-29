import { expect, it } from 'vitest';
import { appPartition } from '@shared/extensions/partition';
import { validateAppWebviewAttach } from './webview';

it('admits an App’s page only with the storage of the account shown', () => {
  const attach = (partition: string, account: string | null) =>
    validateAppWebviewAttach({ partition, src: 'gugu-ext://notes/index.html' }, new Set(['notes']), account).ok;
  expect(attach(appPartition('notes', 'a'), 'a')).toBe(true);
  expect(attach(appPartition('notes', null), null)).toBe(true);
  expect([appPartition('notes', 'b'), appPartition('notes', null), `${appPartition('notes', 'a')}.notes`].map(partition => attach(partition, 'a'))).toEqual([false, false, false]);
});

// Windows allows a path 259 and Chromium writes 131 under the folder (@@@short-partitions).
it('names an App’s storage folder within 33 characters, apart for each account and App', () => {
  const account = 'dddddddd-0000-4000-8000-000000000001', long = `a${'-very-long-app-id'.repeat(3)}`;
  expect(appPartition('notes', account)).toMatch(/^persist:a-[0-9a-f]{12}-notes$/);
  expect(appPartition('notes', null)).toBe('persist:a-0-notes');
  expect(appPartition(long, account)).toMatch(/^persist:a-[0-9a-f]{12}-[0-9a-f]{12}$/);
  expect(appPartition(long, account)).not.toBe(appPartition(`${long}2`, account));
  expect(appPartition('a'.repeat(64), account).slice('persist:'.length).length).toBeLessThanOrEqual(33);
});
