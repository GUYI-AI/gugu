import { describe, expect, it, vi } from 'vitest';

/**
 * A group's folders (`ctx.chat.folders`), as its viewer has them: their own agents' working directories in it, one per
 * machine and path, read from the live identities (identity.active_users, where only an agent's owner reads its path).
 */
const ME = 'me';
const GROUP = 'g';
type Row = Record<string, unknown>;
const tables = vi.hoisted(() => ({} as Record<string, Row[]>));
const agent = (id: string, patch: Row = {}): Row => ({ id, type: 'agent', owner_user_id: 'me', removed_at: null, session_archived_at: null, device_id: 'dev-a', local_path: '/x', updated_at: '2026-11-28T10:00:00Z', ...patch });

vi.mock('@gugu/core/cloud/supabase', () => ({
  createGuguSupabaseClient: () => ({
    from(table: string) {
      // identity.users keeps no path (always NULL); identity.active_users is the users neither removed nor session-archived,
      // with their path (the RLS that shows a path to its owner only is the database's).
      let rows = table === 'active_users'
        ? (tables.users ?? []).filter((row) => !row.removed_at && !row.session_archived_at)
        : table === 'users' ? (tables.users ?? []).map((row) => ({ ...row, local_path: null })) : [...(tables[table] ?? [])];
      const query = {
        select: () => query,
        eq: (column: string, value: unknown) => ((rows = rows.filter((row) => row[column] === value)), query),
        in: (column: string, values: unknown[]) => ((rows = rows.filter((row) => values.includes(row[column]))), query),
        is: (column: string, value: unknown) => ((rows = rows.filter((row) => (row[column] ?? null) === value)), query),
        not: (column: string) => ((rows = rows.filter((row) => (row[column] ?? null) !== null)), query),
        maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
        then: (done: (value: unknown) => unknown, failed: (error: unknown) => unknown) => Promise.resolve({ data: rows, error: null }).then(done, failed),
      };
      return query;
    },
  }),
}));

const { extensionChatOf } = await import('./app-files-core');

describe("a group's folders", () => {
  it("are its viewer's own live agents' working directories, one per machine and path, named by the agent there that changed last", async () => {
    tables.chats = [{ id: GROUP, kind: 'group', name: 'G', source_chat_id: null }];
    tables.users = [
      agent('a1'),
      agent('a2', { updated_at: '2026-11-28T11:00:00Z' }),
      agent('a3', { device_id: 'dev-b', local_path: '/y' }),
      agent('archived', { local_path: '/archived', session_archived_at: '2026-11-01T00:00:00Z' }),
      agent('removed', { local_path: '/removed', removed_at: '2026-11-01T00:00:00Z' }),
      agent('theirs', { local_path: '/theirs', owner_user_id: 'someone' }),
      agent('nowhere', { local_path: null }),
      agent('elsewhere', { local_path: '/not-in-group' }),
      { id: 'h', type: 'human', owner_user_id: null },
    ];
    tables.active_members = ['me', 'a1', 'a2', 'a3', 'archived', 'removed', 'theirs', 'nowhere', 'h'].map((user_id) => ({ chat_id: GROUP, user_id }));
    tables.gugu_devices = [{ device_id: 'dev-a', user_id: 'me', label: 'Laptop', hostname: 'lap', status: 'online' }, { device_id: 'dev-c', user_id: 'someone', label: 'Theirs', hostname: 'th', status: 'online' }];
    const chat = await extensionChatOf('token', GROUP, ME, { identities: async () => [] });
    expect(chat?.folders).toEqual([
      { workspace: 'folder:dev-a/a2', path: '/x', machine: 'Laptop', online: true },
      { workspace: 'folder:dev-b/a3', path: '/y', machine: 'dev-b', online: false },
    ]);
  });

  it('are none when none of its viewer\'s agents with a directory is in it', async () => {
    tables.chats = [{ id: GROUP, kind: 'group', name: 'G', source_chat_id: null }];
    tables.users = [agent('theirs', { owner_user_id: 'someone' })];
    tables.active_members = [{ chat_id: GROUP, user_id: 'me' }, { chat_id: GROUP, user_id: 'theirs' }];
    tables.gugu_devices = [];
    expect(await extensionChatOf('token', GROUP, ME, { identities: async () => [] })).toEqual({ id: GROUP, name: 'G', kind: 'group', groupId: GROUP });
  });
});
