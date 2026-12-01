import { createHash } from 'node:crypto';
import { rpcQuery } from '../../../../../../tests/support/rpcQuery';
import { verifiedFileHandle } from '../../../../../../tests/support/verifiedFileHandle';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FilesPlatform, FileSurface } from './app-files-core';

/**
 * `files.readVersion` gives a text file's version as text (G2). gugu-dev#1865: a text file's history moves to storage, so
 * a version may come back from the database with no text: its bytes, read from storage, are that text's.
 */
const PERSON = '11111111-1111-4111-8111-111111111111';
const CHAT = '33333333-3333-4333-8333-333333333333';
const ITEM = '44444444-4444-4444-8444-444444444444';
const TEXT = '﻿# as it was\r\nsecond line';
const bytes = new TextEncoder().encode(TEXT);
let item: Record<string, unknown>;
let version: Record<string, unknown>;
vi.mock('@gugu/core/cloud/supabase', () => ({
  createGuguSupabaseClient: () => ({ rpc: rpcQuery(async (name: string) => ({ data: [name === 'workspace_version_as' ? version : item], error: null, status: 200 })) }),
}));
const { createAppFiles } = await import('./app-files-core');

const asked: (number | undefined)[] = [];
const platform: FilesPlatform = {
  account: async () => ({ token: 'token', userId: PERSON }),
  hasCapability: () => false,
  sync: { ensureFor: () => undefined, pageFor: () => ({}), grant: () => undefined, revoke: () => undefined, ungrant: () => undefined } as never,
  identities: async () => ({}) as never,
  faces: async () => ({}),
  filesUrl: () => 'http://files.test',
  warn: () => undefined,
  resolveFile: async (_ref, _actor, options) => {
    if (options.localOnly) return null;
    asked.push(options.version);
    return { ...await verifiedFileHandle(bytes, { item_id: ITEM, chat_id: CHAT, version: options.version, file_name: 'notes.md', content_type: 'text/markdown',
      sha256: createHash('sha256').update(bytes).digest('hex') }), reader: { accountId: PERSON, actorId: PERSON } };
  },
};
const files = createAppFiles(platform);
const surface = { pageId: 1, extensionId: 'workspace', itemId: ITEM } as FileSurface;

beforeEach(() => {
  asked.length = 0;
  item = { id: ITEM, chat_id: CHAT, kind: 'document', filename: 'notes.md', content_type: 'text/markdown', size_bytes: 10, version: 3, epoch: 0,
    created_at: null, updated_at: '2026-11-30T14:11:20.503016+00:00', parent_id: null, path: 'notes.md', source_message_ids: [] };
  version = { n: 2, pointer: null, inline_text: null, content_type: 'text/markdown' };
});

describe('a kept version of a text file is read as text', () => {
  it('held in the database: its text, nothing read from storage', async () => {
    version = { ...version, inline_text: '# in the row' };
    expect(await files.readVersion(surface, { ref: { id: ITEM, chat: CHAT }, n: 2 })).toEqual({ n: 2, text: '# in the row' });
    expect(asked).toEqual([]);
  });

  it('held in storage: that version\'s bytes as its text, exactly (a byte order mark and line ends kept)', async () => {
    expect(await files.readVersion(surface, { ref: { id: ITEM, chat: CHAT }, n: 2 })).toEqual({ n: 2, text: TEXT });
    expect(asked).toEqual([2]);
  });

  it('a stored file\'s version stays its bytes', async () => {
    item = { ...item, kind: 'file', filename: 'deal.pdf', content_type: 'application/pdf' };
    const read = await files.readVersion(surface, { ref: { id: ITEM, chat: CHAT }, n: 2 });
    expect(read).toMatchObject({ n: 2, contentType: 'text/markdown' });
    expect(new Uint8Array((read as { bytes: ArrayBuffer }).bytes)).toEqual(bytes);
  });
});
