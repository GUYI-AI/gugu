import { createHash } from 'node:crypto';
import { rpcQuery } from '../../../../../../tests/support/rpcQuery';
import { verifiedFileHandle } from '../../../../../../tests/support/verifiedFileHandle';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FileRevision } from '@gugu/core/shared/fileResolver';
import type { FilesPlatform, FileSurface } from './app-files-core';

/**
 * A chat file opened from its message while the server cannot be reached: the version the message names opens from this
 * machine's bytes of it, when this account read that version here before. The server refusing (not a member, the file
 * gone) is still an error.
 */
const PERSON = '11111111-1111-4111-8111-111111111111';
const CHAT = '33333333-3333-4333-8333-333333333333';
const ITEM = '44444444-4444-4444-8444-444444444444';
const TEXT = '# apricot 49371\n';
const bytes = new TextEncoder().encode(TEXT);
const known: FileRevision = {
  source: 'managed-object', item_id: ITEM, chat_id: CHAT, version: 1, file_name: 'notes.md', content_type: 'text/markdown',
  size_bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
};
// What workspace_get_as answers: no answer at all (supabase-js: no code), or the database's refusal.
let answer: { data: null; error: { message: string; code: string; hint?: string } };
vi.mock('@gugu/core/cloud/supabase', () => ({
  createGuguSupabaseClient: () => ({ rpc: rpcQuery(async () => answer) }),
}));
const { createAppFiles, AppFileError } = await import('./app-files-core');

const asked: { lastKnown?: FileRevision; version?: number; localOnly?: boolean }[] = [];
// The versions this account read on this machine and still has the bytes of.
let read: FileRevision[] = [];
const platform: FilesPlatform = {
  account: async () => ({ token: 'token', userId: PERSON }),
  hasCapability: () => false,
  sync: { ensureFor: () => undefined, pageFor: () => ({}), grant: () => undefined, revoke: () => undefined, ungrant: () => undefined } as never,
  identities: async () => { throw new Error('offline'); },
  faces: async () => ({}),
  filesUrl: () => 'http://files.test',
  warn: () => undefined,
  rememberFile: async revision => { read = [revision, ...read.filter(other => other.version !== revision.version)]; },
  knownFile: async (itemId, version) => read.find(revision => revision.item_id === itemId && (version === undefined || revision.version === version)) ?? null,
  // This machine has the message's version in its file cache; it holds no project version of it.
  resolveFile: async (_ref, _actor, options) => {
    asked.push({ lastKnown: options.lastKnown, version: options.version, localOnly: options.localOnly });
    if (options.localOnly) return null;
    if (!options.lastKnown) throw new Error('fetch failed');
    return { ...await verifiedFileHandle(bytes, options.lastKnown), reader: { accountId: PERSON, actorId: PERSON } };
  },
};
const files = createAppFiles(platform);
const surface = { pageId: 1, extensionId: 'workspace', itemId: ITEM } as FileSurface;

beforeEach(() => { asked.length = 0; read = [known]; });

describe('a chat file opened from its message, offline', () => {
  it('opens the version the message names from this machine\'s bytes', async () => {
    answer = { data: null, error: { message: 'TypeError: fetch failed', code: '' } };
    const target = await files.groupFile(CHAT, ITEM, { version: 1 });
    expect(target).toMatchObject({ chatId: CHAT, itemId: ITEM, name: 'notes.md', file: { version: 1, size: bytes.length } });
    // A page starts slowly offline: its opening holds no authorization, and is used however late it is taken.
    const late = { ...target.opening!, expiresAt: Date.now() - 1 };
    const opened = await files.open(surface, { ref: { id: ITEM, chat: CHAT }, expectedVersion: 1 }, late);
    expect(new TextDecoder().decode(opened.bytes)).toBe(TEXT);
    expect(opened.access).toBe('ro');
    expect(asked.at(-1)).toMatchObject({ lastKnown: known, version: 1 });
  });

  it('the version the message\'s card was told is kept, so it opens offline after this machine kept nothing else', async () => {
    read = [];
    answer = { data: null, error: { message: 'TypeError: fetch failed', code: '' } };
    const target = await files.groupFile(CHAT, ITEM, { version: 1, known });
    expect(target).toMatchObject({ itemId: ITEM, file: { version: 1 } });
    expect(read).toEqual([known]);
  });

  it('a version this machine never read stays an error offline', async () => {
    answer = { data: null, error: { message: 'TypeError: fetch failed', code: '' } };
    await expect(files.groupFile(CHAT, ITEM, { version: 2 })).rejects.toBeInstanceOf(AppFileError);
    read = [];
    await expect(files.groupFile(CHAT, ITEM)).rejects.toBeInstanceOf(AppFileError);
  });

  it('the server refusing is an error, whatever the message names', async () => {
    answer = { data: null, error: { message: 'Not a member', code: '42501', hint: 'workspace_item_not_yours' } };
    await expect(files.groupFile(CHAT, ITEM, { version: 1 })).rejects.toBeInstanceOf(AppFileError);
    expect(asked).toEqual([]);
  });
});
