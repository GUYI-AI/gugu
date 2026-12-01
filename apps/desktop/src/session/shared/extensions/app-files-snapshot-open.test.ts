import { createHash } from 'node:crypto';
import { rpcQuery } from '../../../../../../tests/support/rpcQuery';
import { verifiedFileHandle } from '../../../../../../tests/support/verifiedFileHandle';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FileRevision } from '@gugu/core/shared/fileResolver';
import type { FilesPlatform, FileSurface } from './app-files-core';

/**
 * gugu-dev#1865: a version named for a file (a message's attachment, a `?v=` link) is that snapshot, never the file as it is
 * now. A live text file's content is never a version, so its named version opens read-only from that version's bytes; a
 * stored file's current version is its content, which opens as the file. No version named: the file as it is now.
 */
const PERSON = '11111111-1111-4111-8111-111111111111';
const CHAT = '33333333-3333-4333-8333-333333333333';
const ITEM = '44444444-4444-4444-8444-444444444444';
const SENT = '# as it was sent\n';
const bytes = new TextEncoder().encode(SENT);
const snapshot: FileRevision = {
  source: 'managed-object', item_id: ITEM, chat_id: CHAT, version: 1, file_name: 'notes.md', content_type: 'text/markdown',
  size_bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
};
let row: Record<string, unknown>;
vi.mock('@gugu/core/cloud/supabase', () => ({
  createGuguSupabaseClient: () => ({ rpc: rpcQuery(async () => ({ data: [row], error: null, status: 200 })) }),
}));
const { createAppFiles } = await import('./app-files-core');

const asked: { version?: number }[] = [];
const MARKDOWN = { id: 'markdown', name: 'Markdown' } as never;
const platform: FilesPlatform = {
  account: async () => ({ token: 'token', userId: PERSON }),
  hasCapability: () => false,
  sync: { ensureFor: () => undefined, pageFor: () => ({}), grant: () => undefined, revoke: () => undefined, ungrant: () => undefined } as never,
  identities: async () => ({}) as never,
  faces: async () => ({}),
  filesUrl: () => 'http://files.test',
  warn: () => undefined,
  // An App claims markdown: a snapshot opens with its claim like the file it is a version of.
  claimant: async (typedName) => (typedName.endsWith('.md') ? { suffix: '', app: MARKDOWN, state: false } : null),
  // This machine keeps no copy of it (`localOnly`): every version is the server's.
  resolveFile: async (_ref, _actor, options) => {
    if (options.localOnly) return null;
    asked.push({ version: options.version });
    return { ...await verifiedFileHandle(bytes, { ...snapshot, version: options.version ?? snapshot.version }), reader: { accountId: PERSON, actorId: PERSON } };
  },
};
const files = createAppFiles(platform);
const surface = { pageId: 1, extensionId: 'workspace', itemId: ITEM } as FileSurface;
const document = { id: ITEM, chat_id: CHAT, kind: 'document', filename: 'notes.md', content_type: 'text/markdown', size_bytes: 40,
  version: 3, epoch: 2, created_at: null, updated_at: '2026-11-30T14:11:20.503016+00:00', parent_id: null, path: 'notes.md', source_message_ids: [] };

beforeEach(() => { asked.length = 0; row = { ...document }; });

describe('a named version opens as that snapshot', () => {
  it('a live text file\'s named version: that version\'s bytes, read-only, never the live text', async () => {
    const target = await files.groupFile(CHAT, ITEM, 1);
    expect(target).toMatchObject({ itemId: ITEM, snapshot: 1, file: { document: false, version: 1, size: bytes.length } });
    expect(asked).toEqual([{ version: 1 }]);
    const opened = await files.open(surface, { ref: { id: ITEM, chat: CHAT }, expectedVersion: 1 }, target.opening!);
    expect(opened.access).toBe('ro');
    expect(new TextDecoder().decode(opened.bytes)).toBe(SENT);
    expect(opened.docName).toBe('');
    expect(opened.entry).toMatchObject({ type: 'binary', version: 1, size: bytes.length, claimedBy: MARKDOWN });
  });

  it('a named version with no opening (a tab restored, the page reading it again): still that snapshot, never the live text', async () => {
    const opened = await files.open(surface, { ref: { id: ITEM, chat: CHAT }, expectedVersion: 1 });
    expect(asked).toEqual([{ version: 1 }]);
    expect(opened).toMatchObject({ access: 'ro', docName: '', entry: { type: 'binary', version: 1, size: bytes.length, claimedBy: MARKDOWN } });
    expect(new TextDecoder().decode(opened.bytes)).toBe(SENT);
  });

  it('no version named: the live text file as it is now, its document opened', async () => {
    const target = await files.groupFile(CHAT, ITEM);
    expect(target).not.toHaveProperty('snapshot');
    expect(target.file).toMatchObject({ document: true, version: 3 });
    expect(target.opening).toMatchObject({ epoch: 2 });
    expect(asked).toEqual([]);
  });

  it('a stored file: an older version named is that snapshot; its current version is the file', async () => {
    row = { ...document, kind: 'file', filename: 'deal.pdf', content_type: 'application/pdf' };
    expect(await files.groupFile(CHAT, ITEM, 1)).toMatchObject({ snapshot: 1, file: { version: 1 } });
    asked.length = 0;
    const current = await files.groupFile(CHAT, ITEM, 3);
    expect(current).not.toHaveProperty('snapshot');
    expect(asked).toEqual([]);
  });
});
