import { describe, expect, it, vi } from 'vitest';
import type { AppFileEntry } from '@shared/extensions/app-runtime-protocol';
import { createFile, listEntries, moveFile, openFile, recentEntries, searchEntries } from './files-entry';
import type { GuguHost } from './host';

const chat = '0c4a7e10-0000-4000-8000-000000000001';
const ref = { chat, id: 'file-1' };
const hostWith = (appFiles: Partial<GuguHost['appFiles']>) => ({ appFiles }) as GuguHost;

describe('App file requests', () => {
  it('sends a shared JSON object and preserves folder and creation options', () => {
    const create = vi.fn<GuguHost['appFiles']['create']>();
    createFile(hostWith({ create }), { chat, name: 'notes.json', folder: { id: 'drafts', type: 'folder' } },
      '{"ready":true}', { ifExists: 'use', readOnly: true, sourceMessageIds: ['source-message'] });
    expect(create).toHaveBeenCalledExactlyOnceWith({
      place: { chat }, name: 'notes.json', folder: 'drafts', content: '{\n  "ready": true\n}',
      ifExists: 'use', readOnly: true, sourceMessageIds: ['source-message'],
    });
  });

  it.each(['[1]', 'null', '42', '{not-json'])('refuses a JSON payload without a shared object root: %s', (content) => {
    const create = vi.fn<GuguHost['appFiles']['create']>();
    expect(() => createFile(hostWith({ create }), { chat, name: 'notes.json' }, content)).toThrow(expect.objectContaining({ code: 'invalid' }));
    expect(create).not.toHaveBeenCalled();
  });

  it('keeps chat pagination and search filters, and sends only the recent limit', () => {
    const list = vi.fn<GuguHost['appFiles']['list']>();
    const search = vi.fn<GuguHost['appFiles']['search']>();
    const recent = vi.fn<GuguHost['appFiles']['recent']>();
    const host = hostWith({ list, search, recent });
    listEntries(host, { chat: chat.toUpperCase(), folder: ' Team ', kind: 'folder', name: ' draft ', limit: 20, offset: 40 });
    searchEntries(host, { query: 'plan', suffixes: ['.MD'], limit: 5 });
    recentEntries(host, { query: 'ignored here', limit: 4 });
    expect(list).toHaveBeenCalledExactlyOnceWith({ place: { chat }, folder: 'Team', kind: 'folder', name: 'draft', limit: 20, offset: 40 });
    expect(search).toHaveBeenCalledExactlyOnceWith({ query: 'plan', suffixes: ['.md'], limit: 5 });
    expect(recent).toHaveBeenCalledExactlyOnceWith({ limit: 4 });
  });

  it('moves a file to the chat root without renaming it', () => {
    const move = vi.fn<GuguHost['appFiles']['move']>();
    moveFile(hostWith({ move }), ref, { folder: '' });
    expect(move).toHaveBeenCalledExactlyOnceWith({ ref, folder: '' });
  });
});

describe('chunked App files', () => {
  const entry = {
    ...ref, name: 'capture.bin', savedName: 'capture.bin', displayName: 'capture', path: 'capture.bin',
    type: 'binary', contentType: 'application/octet-stream', size: null, updatedAt: '2026-12-01T05:00:00Z',
    parentId: null, systemRole: null, suffix: '.bin', claimedBy: null, appState: false,
    readOnly: true, createdAt: null, createdBy: null, updatedBy: null, sourceMessageIds: [],
  } satisfies AppFileEntry;
  it.each(['# 计划\n\n- [ ] check', ''])('opens a read-only Markdown snapshot with no live file for %j', async text => {
    const markdown = { ...entry, type: 'text' as const, contentType: 'text/markdown', name: 'plan.md', readOnly: false };
    const host = hostWith({});
    const file = await openFile(host, Promise.resolve({ entry: markdown, docName: '', access: 'ro',
      documentText: text, self: { userId: 'reader', name: 'Reader' } })) as {
        text: string; readOnly: boolean; readOnlyReason: string; insert(offset: number, added: string): void;
        bytes(): Promise<Uint8Array>; close(): void;
      };
    try {
      expect(file.readOnly).toBe(true);
      expect(file.readOnlyReason).toBe('no-live-documents');
      expect(file.text).toBe(text);
      expect(new TextDecoder().decode(await file.bytes())).toBe(text);
      expect(() => file.insert(0, 'x')).toThrow(expect.objectContaining({ code: 'read-only' }));
    } finally { file.close(); }
  });

  const chunkSize = 512 * 1024;

  it('reads successive pieces at the opened revision and releases a handle only once', async () => {
    const read = vi.fn<GuguHost['appFiles']['read']>()
      .mockResolvedValueOnce({ data: Uint8Array.of(2, 5), size: 10, offset: 7 })
      .mockResolvedValueOnce({ data: Uint8Array.of(8), size: 10, offset: 9 });
    const close = vi.fn<GuguHost['appFiles']['close']>().mockResolvedValue(undefined);
    const file = await openFile(hostWith({ read, close }), Promise.resolve({ entry, docName: '', access: 'ro', self: { userId: 'reader', name: 'Reader' }, chunked: true })) as {
      read(offset: number, length: number): Promise<Uint8Array>;
      close(): Promise<void>;
      size: number | null;
    };

    await expect(file.read(7, chunkSize + 1)).resolves.toEqual(Uint8Array.of(2, 5, 8));
    const versionedRef = { ...ref, updatedAt: entry.updatedAt };
    expect(read.mock.calls).toEqual([
      [{ ref: versionedRef, offset: 7, length: chunkSize }],
      [{ ref: versionedRef, offset: 9, length: chunkSize - 1 }],
    ]);
    expect(file.size).toBe(10);
    await expect(file.read(-1, 1)).rejects.toMatchObject({ code: 'invalid' });
    await file.close();
    await file.close();
    await expect(file.read(0, 1)).rejects.toMatchObject({ code: 'failed' });
    expect(read).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledExactlyOnceWith({ ref: versionedRef });
  });
});
