import { beforeEach, expect, it, vi } from 'vitest';

const world = vi.hoisted(() => ({
  owner: 'owner', archivedAt: null as string | null, peerOwner: 'owner',
  chats: [] as Record<string, unknown>[], messages: [] as Record<string, unknown>[],
}));
vi.mock('@/lib/supabase', () => {
  const from = (table: string) => {
    let single = false;
    const query = new Proxy({
      then(resolve: (result: { data: unknown; error: null }) => unknown) {
        const rows = table === 'chats' ? world.chats : world.messages;
        return Promise.resolve(resolve({ data: single ? rows[0] : rows, error: null }));
      },
    }, { get(target, key) {
      if (key === 'then') return target.then;
      return () => { if (key === 'single') single = true; return query; };
    } });
    return query;
  };
  return {
    chatDb: { from },
    identityDb: { rpc: () => ({ abortSignal: async () => ({ data: [{ agent_user_id: 'assistant', device_id: 'retired-device' }], error: null }) }) },
  };
});
vi.mock('@/lib/sessionPublication', () => ({ getRendererSession: () => ({ user: { id: world.owner } }) }));
vi.mock('@/lib/authSessionLoss', () => ({ currentAuthSessionSignal: () => new AbortController().signal }));
vi.mock('@/lib/identityReadAdapter', () => ({ readDisplayIdentities: async () => [{
  id: 'assistant', type: 'agent', owner_user_id: world.peerOwner, display_name: 'Retired assistant',
  session_archived_at: world.archivedAt,
}] }));
vi.mock('@/session/renderer/lib/ipc', () => ({ rpcOn: () => ({}) }));
vi.mock('@/session/renderer/lib/machine-routing', () => ({ machineRegistry: { machineOf: () => null } }));

beforeEach(() => {
  world.owner = 'owner'; world.peerOwner = 'owner'; world.archivedAt = null;
  world.chats = [{ id: 'dm', public_id: 42, name: 'Retired assistant', created_at: '2026-11-01T00:00:00Z',
    last_message_at: '2026-11-01T01:00:00Z', members: [{ user_id: 'owner' }, { user_id: 'assistant' }] }];
  world.messages = [{ id: 'original-message', chat_id: 'dm', sender_user_id: 'assistant', seq: 1,
    content: 'Original assistant history', content_type: 'text', created_at: '2026-11-01T01:00:00Z' }];
});

it('keeps an unarchived personal assistant out of the old private chat archive', async () => {
  const { readLegacyDmList } = await import('../../../apps/desktop/src/components/legacy-dm-history/data');
  expect((await readLegacyDmList({ ownerUserId: 'owner' })).rows).toEqual([]);
});

it('finds an archived retired assistant after a cold reader restart and opens its original messages', async () => {
  world.archivedAt = '2026-12-04T00:00:00Z';
  const before = await import('../../../apps/desktop/src/components/legacy-dm-history/data');
  expect((await before.readLegacyDmList({ ownerUserId: 'owner' })).rows.map(row => row.id)).toEqual(['dm']);
  vi.resetModules();
  const after = await import('../../../apps/desktop/src/components/legacy-dm-history/data');
  expect((await after.readLegacyDmList({ ownerUserId: 'owner' })).rows.map(row => row.id)).toEqual(['dm']);
  const page = await after.readLegacyDmMessages({ ownerUserId: 'owner' }, 'dm');
  expect(page.rows).toMatchObject([{ id: 'original-message', seq: 1, content: 'Original assistant history' }]);
});

it('still refuses another owners assistant even when its identity is archived', async () => {
  world.archivedAt = '2026-12-04T00:00:00Z'; world.peerOwner = 'another-owner';
  const { readLegacyDmList, readLegacyDmMessages } = await import('../../../apps/desktop/src/components/legacy-dm-history/data');
  expect((await readLegacyDmList({ ownerUserId: 'owner' })).rows).toEqual([]);
  await expect(readLegacyDmMessages({ ownerUserId: 'owner' }, 'dm')).rejects.toThrow('not owned');
});
