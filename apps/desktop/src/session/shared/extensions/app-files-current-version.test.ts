import { rpcQuery } from '../../../../../../tests/support/rpcQuery';
import { verifiedFileHandle } from '../../../../../../tests/support/verifiedFileHandle';
import { describe, expect, it, vi } from 'vitest';
import type { FilesPlatform, FileSurface } from './app-files-core';

/**
 * An App's download and forward take a file at its current version, as the database says. This device's records know
 * only the versions it keeps: after v2 is published from another device, the newest one kept here is still v1.
 */
const PERSON = '11111111-1111-4111-8111-111111111111';
const CHAT = '33333333-3333-4333-8333-333333333333';
const ITEM = '44444444-4444-4444-8444-444444444444';
const row = {
  id: ITEM, chat_id: CHAT, kind: 'file', filename: 'deal.pdf', content_type: 'application/pdf', size_bytes: 2,
  created_at: '2026-11-11T00:00:00Z', updated_at: '2026-11-11T01:00:00Z', created_by: PERSON, source_message_ids: [], pointer: null,
  epoch: 3, version: 2, parent_id: null, system_role: null, path: 'deal.pdf',
};
vi.mock('@gugu/core/cloud/supabase', () => ({
  createGuguSupabaseClient: () => ({
    rpc: rpcQuery(async (name: string) => ({ data: name === 'workspace_get_as' ? [row] : [], error: null })),
  }),
}));
const { createAppFiles } = await import('./app-files-core');

const asked: { version?: number; localOnly?: boolean }[] = [];
const kept = (version: number, bytes: string) => verifiedFileHandle(new TextEncoder().encode(bytes), {
  item_id: ITEM, chat_id: CHAT, version, file_name: 'deal.pdf', content_type: 'application/pdf',
  workspace: { path: 'deal.pdf' } as never,
});
const platform: FilesPlatform = {
  account: async () => ({ token: 'token', userId: PERSON }),
  hasCapability: () => false,
  sync: { ensureFor: () => undefined, pageFor: () => ({}), grant: () => undefined, revoke: () => undefined, ungrant: () => undefined } as never,
  identities: async () => [],
  faces: async () => ({}),
  filesUrl: () => 'http://files.test',
  warn: () => undefined,
  // This device keeps v1 only; v2 is read from the cloud.
  resolveFile: async (_ref, _actor, options) => {
    asked.push({ version: options.version, localOnly: options.localOnly });
    if (options.localOnly) return options.version === undefined || options.version === 1 ? kept(1, 'v1') : null;
    return kept(options.version ?? 2, options.version === 1 ? 'v1' : 'v2');
  },
};
const files = createAppFiles(platform);
const surface: FileSurface = { pageId: 1, extensionId: 'app', itemId: ITEM } as FileSurface;

describe('download and forward after another device published v2', () => {
  it('download saves v2, not the v1 this device keeps', async () => {
    asked.length = 0;
    const source = await files.downloadSource(surface, { ref: { id: ITEM } });
    expect(source.kind).toBe('file');
    const file = (source as { file: { revision: { version?: number } } }).file;
    expect(file.revision.version).toBe(2);
    expect(asked).toEqual([{ version: 2, localOnly: false }]);
  });

  it('forward sends v2', async () => {
    asked.length = 0;
    const detail = await files.forwardTargets(surface, { refs: [{ id: ITEM }] });
    expect(detail).toEqual({ chatId: CHAT, files: [expect.objectContaining({ itemId: ITEM, version: 2 })] });
    expect(asked).toEqual([]);
  });
});
