import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppComposeDetail, AppFileEntry } from '@shared/extensions/app-runtime-protocol';

/**
 * #50 A draft into the binding's conversation carrying files (`attach`): each of its folder by path (the binding's `files`),
 * found again under the selection the draft goes to; the App hears back the binding only.
 */
const OWNER = '11000000-0000-4000-8000-000000000001';
const OTHER = '22000000-0000-4000-8000-000000000002';
const CHAT = '33000000-0000-4000-8000-000000000003';
const ELSEWHERE = '55000000-0000-4000-8000-000000000005';
const FILE_ID = '66000000-0000-4000-8000-000000000006';
const state = vi.hoisted(() => ({
  owner: '', selectedBy: '', handle: 'h1', member: true,
  grants: {} as Record<string, boolean>, filesChat: '', afterList: undefined as (() => void) | undefined,
}));
const files = vi.hoisted(() => ({ list: vi.fn(), read: vi.fn(), resourceChat: vi.fn() }));
const denied = (message: string) => Object.assign(new Error(message), { code: 'denied' });
vi.mock('@gugu/core', () => ({ userIdFromSupabaseAccessToken: (token: string) => token || null }));
vi.mock('./account-token', () => ({ currentAccountAccessToken: async () => state.owner || null }));
vi.mock('./app-files', () => ({ unreadBindingChatChoices: async () => [], boundConversationFiles: files }));
vi.mock('./extensions-root', () => ({ extensionsService: () => ({
  conversationBinding: (owner: string, _app: string, name: string, action: string) => {
    if (!state.grants[action] || name !== 'main') throw denied('no grant');
    return owner === state.selectedBy ? { ownerId: owner, name, chatId: action === 'files' && state.filesChat ? state.filesChat : CHAT, handle: state.handle } : null;
  },
}) }));
vi.mock('@gugu/core/cloud/supabase', () => ({ createGuguSupabaseClient: () => ({ from: () => {
  const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: state.member ? { chat_id: CHAT } : null, error: null }) };
  return query;
} }) }));
const { draftIntoBoundConversation } = await import('./app-unread-bindings');

function entry(path: string, patch: Partial<AppFileEntry> = {}): AppFileEntry {
  const name = path.split('/').pop()!;
  return { id: FILE_ID, chat: CHAT, name, savedName: name, contentType: 'text/markdown', type: 'text', parentId: null, path, systemRole: null,
    suffix: '.md', displayName: name, claimedBy: null, appState: false, size: 12, version: 3, createdAt: '2026-11-11T00:00:00Z',
    updatedAt: '2026-11-11T01:00:00Z', ...patch } as AppFileEntry;
}
let drafted: AppComposeDetail[];
const draft = (attach: unknown, text = 'Look at these') => draftIntoBoundConversation('assistant', { text, draft: true, to: { binding: 'main' }, attach },
  async (detail) => { drafted.push(detail); });

beforeEach(() => {
  Object.assign(state, { owner: OWNER, selectedBy: OWNER, handle: 'h1', member: true, grants: { draft: true, files: true }, filesChat: '', afterList: undefined });
  drafted = [];
  files.list.mockReset().mockImplementation(async (_chat: string, folder: string) => {
    state.afterList?.();
    return folder === 'notes' ? [entry('notes/plan.md'), entry('notes/sub', { type: 'folder' }), entry('notes/theirs.md', { chat: ELSEWHERE })] : [entry('today.md')];
  });
  files.resourceChat.mockReset().mockResolvedValue(CHAT);
});

describe('a draft carrying files', () => {
  it('pills of the conversation\'s files, in order, into the composer; the App hears the binding only', async () => {
    const answer = await draft([{ file: 'notes/plan.md' }, { file: 'today.md' }]);
    expect(answer).toEqual({ to: { binding: 'main' } });
    expect(drafted).toEqual([{ chatId: CHAT, text: 'Look at these\n', refs: [
      { label: 'plan.md', link: `gugu-file://${FILE_ID}?v=3` },
      { label: 'today.md', link: `gugu-file://${FILE_ID}?v=3` },
    ] }]);
    expect(files.list.mock.calls).toEqual([[CHAT, 'notes'], [CHAT, '']]);
  });

  it('files alone, without text', async () => {
    await draft([{ file: 'today.md' }], '');
    expect(drafted).toEqual([{ chatId: CHAT, text: '', refs: [{ label: 'today.md', link: `gugu-file://${FILE_ID}?v=3` }] }]);
  });
});

describe('what a draft may not carry', () => {
  it('a file without the binding\'s files: refused, nothing drafted', async () => {
    state.grants.files = false;
    await expect(draft([{ file: 'today.md' }])).rejects.toMatchObject({ code: 'denied' });
    expect(drafted).toEqual([]);
  });

  it('what is not there is not-found: another chat\'s row, a folder, an unknown file', async () => {
    for (const attach of [{ file: 'notes/theirs.md' }, { file: 'notes/sub' }, { file: 'notes/none.md' }]) {
      await expect(draft([attach])).rejects.toMatchObject({ code: 'not-found' });
    }
    files.list.mockRejectedValueOnce(Object.assign(new Error('no such folder'), { code: 'not-found' }));
    await expect(draft([{ file: 'nowhere/x.md' }])).rejects.toMatchObject({ code: 'not-found' });
    expect(drafted).toEqual([]);
  });

  it('a folder that cannot be read now is a failure of its class', async () => {
    files.list.mockRejectedValueOnce(Object.assign(new Error('down'), { code: 'failed' }));
    await expect(draft([{ file: 'today.md' }])).rejects.toMatchObject({ code: 'failed', reason: 'unreadable' });
    expect(drafted).toEqual([]);
  });

  it('the account or the selection changing while files are found: refused, nothing drafted', async () => {
    state.afterList = () => { state.owner = OTHER; };
    await expect(draft([{ file: 'today.md' }, { file: 'notes/plan.md' }])).rejects.toMatchObject({ code: 'denied' });
    // Refused before the next folder is asked for.
    expect(files.list).toHaveBeenCalledTimes(1);
    state.owner = OWNER;
    state.afterList = () => { state.handle = 'h2'; };
    await expect(draft([{ file: 'today.md' }])).rejects.toMatchObject({ code: 'denied' });
    state.handle = 'h1'; state.afterList = undefined;
    // Files found for another conversation than the one the draft goes to are not its files.
    state.handle = 'h1'; state.filesChat = ELSEWHERE;
    files.resourceChat.mockResolvedValue(ELSEWHERE);
    await expect(draft([{ file: 'today.md' }])).rejects.toMatchObject({ code: 'denied' });
    expect(drafted).toEqual([]);
  });

  it.each([
    ['a path out of the folder', [{ file: '../x.md' }]], ['an id for a path', [{ file: FILE_ID }]], ['a chat beside the file', [{ file: 'today.md', chat: CHAT }]],
    ['an agent\'s resource', [{ domain: 'files', key: 'reports/q3.pdf' }]],
    ['an empty list', []], ['ten files', Array.from({ length: 10 }, () => ({ file: 'today.md' }))], ['a bare string', ['today.md']],
  ])('refuses %s before anything is asked', async (_what, attach) => {
    await expect(draft(attach)).rejects.toMatchObject({ code: 'invalid' });
    expect(files.list).not.toHaveBeenCalled();
    expect(drafted).toEqual([]);
  });

  it('attach goes only with a draft into a binding\'s conversation, and never beside refs or images', async () => {
    const send = (args: Record<string, unknown>) => draftIntoBoundConversation('assistant', { text: 'x', ...args }, async (detail) => { drafted.push(detail); });
    await expect(send({ to: { binding: 'main' }, attach: [{ file: 'today.md' }] })).rejects.toMatchObject({ code: 'invalid' });
    await expect(send({ draft: true, to: { binding: 'main' }, attach: [{ file: 'today.md' }], refs: [{ file: { chat: CHAT, id: FILE_ID } }] })).rejects.toMatchObject({ code: 'invalid' });
    expect(drafted).toEqual([]);
  });
});
