import { createHash } from 'node:crypto';
import { rpcQuery } from '../../../../../../tests/support/rpcQuery';
import { verifiedFileHandle } from '../../../../../../tests/support/verifiedFileHandle';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FileReadRevokedError, type FileRevision } from '@gugu/core/shared/fileResolver';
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
// What workspace_get_as answers: no answer at all (postgrest-js: status 0), a gateway's 5xx, or the database's refusal.
let answer: { data: null; error: { message: string; code: string; hint?: string }; status: number };
const OFFLINE = { data: null, error: { message: 'TypeError: fetch failed', code: '' }, status: 0 } as const;
vi.mock('@gugu/core/cloud/supabase', () => ({
  createGuguSupabaseClient: () => ({ rpc: rpcQuery(async () => answer) }),
}));
const { createAppFiles, AppFileError } = await import('./app-files-core');

const asked: { lastKnown?: FileRevision; version?: number; localOnly?: boolean }[] = [];
// The versions this account read on this machine and still has the bytes of.
let read: FileRevision[] = [];
const forgotten: string[] = [];
// The server's answer behind the bytes (the handle's acknowledgement): by default none comes, as on a network that drops.
let acknowledgement: () => Promise<void> = () => new Promise(() => undefined);
const platform: FilesPlatform = {
  account: async () => ({ token: 'token', userId: PERSON }),
  hasCapability: () => false,
  sync: { ensureFor: () => undefined, pageFor: () => ({}), grant: () => undefined, revoke: () => undefined, ungrant: () => undefined } as never,
  identities: async () => { throw new Error('offline'); },
  faces: async () => ({}),
  filesUrl: () => 'http://files.test',
  warn: () => undefined,
  forgetFile: async (itemId, version) => {
    forgotten.push(version === undefined ? itemId : `${itemId}@${version}`);
    read = read.filter(revision => revision.item_id !== itemId || version !== undefined && revision.version !== version);
  },
  knownFile: async (itemId, version) => read.find(revision => revision.item_id === itemId && (version === undefined || revision.version === version)) ?? null,
  // This machine has the message's version in its file cache; it holds no project version of it.
  resolveFile: async (_ref, _actor, options) => {
    asked.push({ lastKnown: options.lastKnown, version: options.version, localOnly: options.localOnly });
    if (options.localOnly) return null;
    if (!options.lastKnown) throw new Error('fetch failed');
    return { ...await verifiedFileHandle(bytes, options.lastKnown), acknowledgement: () => acknowledgement(), reader: { accountId: PERSON, actorId: PERSON } };
  },
};
const files = createAppFiles(platform);
const surface = { pageId: 1, extensionId: 'workspace', itemId: ITEM } as FileSurface;

beforeEach(() => { asked.length = 0; forgotten.length = 0; read = [known]; acknowledgement = () => new Promise(() => undefined); });

describe('a chat file opened from its message, offline', () => {
  it('opens the version the message names from this machine\'s bytes', async () => {
    answer = OFFLINE;
    const target = await files.groupFile(CHAT, ITEM, 1);
    expect(target).toMatchObject({ chatId: CHAT, itemId: ITEM, name: 'notes.md', file: { version: 1, size: bytes.length } });
    // A page starts slowly offline: its opening holds no authorization, and is used however late it is taken.
    const late = { ...target.opening!, expiresAt: Date.now() - 1 };
    const opened = await files.open(surface, { ref: { id: ITEM, chat: CHAT }, expectedVersion: 1 }, late);
    expect(new TextDecoder().decode(opened.bytes)).toBe(TEXT);
    expect(opened.access).toBe('ro');
    expect(asked.at(-1)).toMatchObject({ lastKnown: known, version: 1 });
  });

  it('opens at once while the server\'s answer behind it never comes; a refusal of the reader then forgets that version', async () => {
    answer = OFFLINE;
    const open = async () => files.open(surface, { ref: { id: ITEM, chat: CHAT }, expectedVersion: 1 }, (await files.groupFile(CHAT, ITEM, 1)).opening!);
    expect(new TextDecoder().decode((await open()).bytes)).toBe(TEXT);
    expect(forgotten).toEqual([]);
    acknowledgement = async () => { throw new FileReadRevokedError('access'); };
    expect(new TextDecoder().decode((await open()).bytes)).toBe(TEXT);
    await vi.waitFor(() => expect(forgotten).toEqual([`${ITEM}@1`]));
    await expect(files.groupFile(CHAT, ITEM, 1)).rejects.toBeInstanceOf(AppFileError);
  });

  it('a version gone forgets that version only: the server prunes old versions of a file that stays', async () => {
    answer = OFFLINE;
    read = [known, { ...known, version: 2 }];
    acknowledgement = async () => { throw new FileReadRevokedError('gone'); };
    await files.open(surface, { ref: { id: ITEM, chat: CHAT }, expectedVersion: 1 }, (await files.groupFile(CHAT, ITEM, 1)).opening!);
    await vi.waitFor(() => expect(forgotten).toEqual([`${ITEM}@1`]));
    expect(read).toEqual([{ ...known, version: 2 }]);
  });

  it('a version moved on is not this reader refused: it still opens offline', async () => {
    answer = OFFLINE;
    acknowledgement = async () => { throw new FileReadRevokedError('revision'); };
    await files.open(surface, { ref: { id: ITEM, chat: CHAT }, expectedVersion: 1 }, (await files.groupFile(CHAT, ITEM, 1)).opening!);
    await new Promise(done => setTimeout(done, 10));
    expect(forgotten).toEqual([]);
  });

  it('a gateway\'s 5xx is an answer, not offline: nothing opens from these bytes', async () => {
    answer = { data: null, error: { message: 'Bad gateway', code: '' }, status: 502 };
    await expect(files.groupFile(CHAT, ITEM, 1)).rejects.toBeInstanceOf(AppFileError);
    expect(asked).toEqual([]);
    expect(forgotten).toEqual([]);
  });

  it('a version this machine never read stays an error offline', async () => {
    answer = OFFLINE;
    await expect(files.groupFile(CHAT, ITEM, 2)).rejects.toBeInstanceOf(AppFileError);
    read = [];
    await expect(files.groupFile(CHAT, ITEM)).rejects.toBeInstanceOf(AppFileError);
  });

  it('the server refusing is an error, whatever the message names, and what was read here no longer opens offline', async () => {
    answer = { data: null, error: { message: 'Not a member', code: '42501', hint: 'workspace_item_not_yours' }, status: 403 };
    await expect(files.groupFile(CHAT, ITEM, 1)).rejects.toBeInstanceOf(AppFileError);
    expect(asked).toEqual([]);
    expect(forgotten).toEqual([ITEM]);
    answer = OFFLINE;
    await expect(files.groupFile(CHAT, ITEM, 1)).rejects.toBeInstanceOf(AppFileError);
  });
});
