import { beforeEach, describe, expect, it, vi } from 'vitest';
import { rpcQuery } from '../../../../../../tests/support/rpcQuery';
import { verifiedFileHandle } from '../../../../../../tests/support/verifiedFileHandle';
import type { FileSurface, FilesPlatform } from './app-files-core';
import type { PageSync } from './file-sync-core';
import type { AppFileUpload } from './app-runtime-protocol';

type RpcArgs = Record<string, unknown>;
type RpcOutcome = { data: unknown; error: { message: string } | null; status: number };
const backend = vi.hoisted(() => ({
  rpc: vi.fn<(name: string, args: RpcArgs) => RpcOutcome>(),
  remove: vi.fn<(keys: string[]) => Promise<{ error: null }>>(),
  place: vi.fn<(placement: RpcArgs) => Promise<unknown>>(),
  document: vi.fn<() => Promise<string>>(),
  settings: { workspace: { show_app_data: false } },
}));

vi.mock('@gugu/core/cloud/supabase', () => ({
  createGuguSupabaseClient: () => ({
    rpc: rpcQuery(backend.rpc),
    from: () => ({
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: { chat_id: CHAT }, error: null }) }),
      }),
    }),
    storage: { from: () => ({ remove: backend.remove }) },
  }),
}));
vi.mock('@gugu/core/cloud/attachmentsApi', async load => ({
  ...await load<typeof import('@gugu/core/cloud/attachmentsApi')>(),
  configuredEndpoint: () => ({ baseUrl: 'http://files.test', headers: {} }),
  withUploadedAttachment: async (_endpoint: unknown, _source: unknown, _options: unknown, place: (key: string) => Promise<unknown>) =>
    await place('test-staging-key'),
  placeAttachment: (_endpoint: unknown, input: RpcArgs) => backend.place(input),
}));
vi.mock('./chat-folder-text', async load => ({
  ...await load<typeof import('./chat-folder-text')>(),
  readDocumentText: backend.document,
}));
vi.mock('@gugu/core/cloud/userSettings', () => ({
  readUserSettingsConfig: async () => backend.settings,
  updateUserSettingsConfig: async (_client: unknown, _person: string, _scope: string, update: (current: typeof backend.settings) => typeof backend.settings) => {
    backend.settings = update(backend.settings);
  },
}));

const { createAppFiles, readPersonalGroupFiles, removePersonalGroupFile } = await import('./app-files-core');
const { resetInstallationCapabilitiesForTest } = await import('@gugu/core/cloud/optionalServices');
const offering = (...names: string[]) => resetInstallationCapabilitiesForTest({ release: 'test', capabilities: new Set(names) });
const PERSON = '11111111-1111-4111-8111-111111111111';
const ACTOR = '22222222-2222-4222-8222-222222222222';
const CHAT = '33333333-3333-4333-8333-333333333333';
const TOPIC = '33333333-3333-4333-8333-333333333334';
const DOC = '44444444-4444-4444-8444-444444444444';
const IMAGE = '44444444-4444-4444-8444-444444444445';
const SECOND_IMAGE = '44444444-4444-4444-8444-444444444446';
const FOLDER = '44444444-4444-4444-8444-444444444447';
const MISSING = '44444444-4444-4444-8444-444444444448';
const MESSAGE = '55555555-5555-4555-8555-555555555555';
const AT = '2026-11-20T09:00:00Z';
const LATER = '2026-11-20T10:00:00Z';
const COPY = '44444444-4444-4444-8444-444444444449';

const document = {
  id: DOC, chat_id: CHAT, kind: 'document', filename: 'notes.md', content_type: 'text/markdown',
  size_bytes: 4, source_message_ids: [MESSAGE], created_by: PERSON, updated_by: ACTOR,
  read_only: false, created_at: AT, updated_at: AT, epoch: 5, parent_id: null,
  system_role: null, path: 'notes.md', metadata: { label: 'notes' }, pointer: null, host_device_id: null,
};

type PublishedFile = NonNullable<Awaited<ReturnType<NonNullable<FilesPlatform['publishFile']>>>>;
const image = {
  ...document, id: IMAGE, kind: 'file', filename: 'front.png', content_type: 'image/png',
  path: 'front.png', pointer: 'test-front-bytes', parent_id: FOLDER, availability: 'available',
  is_mine: true, expires_at: null,
} satisfies PublishedFile;
const secondImage = { ...image, id: SECOND_IMAGE, filename: 'back.png', path: 'back.png', pointer: 'test-back-bytes' };
const folder = { ...document, id: FOLDER, kind: 'folder', filename: 'Pages', path: 'Pages', system_role: 'attachments', child_count: '2' };
const rows = [document, image, secondImage, folder];
const surface: FileSurface = { pageId: 71, extensionId: 'notebook', itemId: DOC };
const writer: FileSurface = { ...surface, itemId: IMAGE, asAgent: ACTOR };
const ok = (data: unknown): RpcOutcome => ({ data, error: null, status: 200 });
const fail = (message: string, status = 400): RpcOutcome => ({ data: null, error: { message }, status });
const ref = (id: string) => ({ id });
const originalRpc = (name: string, args: RpcArgs): RpcOutcome => {
  switch (name) {
    case 'workspace_get_as': return ok(rows.filter(row => row.id === args.p_item_id));
    case 'workspace_list_as': return ok(rows.filter(row => args.p_exact !== true || row.filename === args.p_name));
    case 'workspace_items_as': return ok(rows.filter(row => (args.p_item_ids as string[]).includes(row.id)));
    case 'workspace_search':
    case 'workspace_recent': return ok([{ ...document, chat_name: 'Notebook', chat_kind: 'group', opened_at: AT }]);
    case 'chat_facts': return ok({ id: args.p_chat_id, kind: 'topic', source_chat_id: CHAT });
    case 'workspace_mkdir_as': return ok([folder]);
    case 'workspace_create_document_as': return ok([{ ...document, filename: args.p_title, path: args.p_title, content_type: 'application/json' }]);
    case 'workspace_move_as': return ok([{ ...image, filename: args.p_name, path: `Pages/${args.p_name}` }]);
    case 'workspace_copy_as': return ok({ ...document, id: COPY, filename: 'notes (2).md', path: 'notes (2).md' });
    case 'file_storage_mark_as': return ok(1);
    case 'workspace_delete_as': return ok([folder, image]);
    case 'workspace_deletable_as': return ok([IMAGE]);
    case 'list_member_ids': return ok([{ user_id: PERSON }, { user_id: ACTOR }]);
    case 'list_my_chats_as': return ok([
      { chat_id: CHAT, kind: 'group', name: 'Notebook', last_message_at: AT },
      { chat_id: TOPIC, kind: 'topic', name: null, last_message_at: null },
      { chat_id: MISSING, kind: 'ai', name: 'Old chat' },
    ]);
    case 'workspace_status_as':
    case 'workspace_clash_as': return ok(null);
    default: throw new Error(`Unexpected test RPC ${name}`);
  }
};

function fixture(grants: ('files:read' | 'files:write')[] = ['files:read', 'files:write'], options: { publisher?: boolean } = {}) {
  const page: PageSync = {
    id: surface.pageId, extensionId: surface.extensionId, port: { post: vi.fn(), close: vi.fn() },
    grants: new Map(), keys: new Map(), wills: new Map(), waitingUp: false, returns: new Map(),
  };
  const sync = {
    ensureFor: vi.fn<FilesPlatform['sync']['ensureFor']>(),
    pageFor: vi.fn<FilesPlatform['sync']['pageFor']>(() => page),
    grant: vi.fn<FilesPlatform['sync']['grant']>(),
    ungrant: vi.fn<FilesPlatform['sync']['ungrant']>(),
    revoke: vi.fn<FilesPlatform['sync']['revoke']>(),
    onPageRelease: vi.fn<NonNullable<FilesPlatform['sync']['onPageRelease']>>(() => () => {}),
  };
  const account = vi.fn<FilesPlatform['account']>(async () => ({ token: 'test-account', userId: PERSON }));
  const identities = vi.fn<FilesPlatform['identities']>(async (_token, ids) => ids.map(id => ({
    id, name: id === PERSON ? 'Librarian' : 'Notes agent', avatar: null, kind: id === PERSON ? 'human' : 'agent',
  })));
  const resolveFile = vi.fn<NonNullable<FilesPlatform['resolveFile']>>();
  const publishFile = vi.fn<NonNullable<FilesPlatform['publishFile']>>(async () => null);
  const files = createAppFiles({
    account, hasCapability: (_app, capability) => grants.includes(capability), sync,
    identities, faces: async () => ({}),
    resolveFile, ...(options.publisher === false ? {} : { publishFile }), warn: vi.fn(),
  });
  return { files, account, sync, identities, resolveFile, publishFile };
}

const upload: AppFileUpload = { name: 'front.png', contentType: 'image/png', bytes: new Uint8Array([1, 2, 3]).buffer };

beforeEach(() => {
  vi.resetAllMocks();
  backend.rpc.mockImplementation(originalRpc);
  backend.remove.mockResolvedValue({ error: null });
  backend.place.mockResolvedValue({ ...image, updated_at: LATER });
  backend.document.mockResolvedValue('note');
  backend.settings = { workspace: { show_app_data: false } };
  offering('collab_files');
});

describe('Personal batch file actions', () => {
  it('lists only files in the requested chat, excluding app data and protecting other authors', async () => {
    backend.rpc.mockImplementation((op, args) => op === 'workspace_list_as' ? ok([
      ...rows, { ...image, id: 'other', created_by: ACTOR }, { ...image, id: 'locked', read_only: true },
      { ...image, id: 'hidden', path: '.appdata/mail/index.json' }, { ...image, id: 'external', chat_id: TOPIC },
    ]) : originalRpc(op, args));
    const items = await readPersonalGroupFiles('test', PERSON, CHAT);
    expect(items.map(f => f.protectedBy)).toEqual([null, 'policy', 'author', 'readonly']);
    expect(backend.remove).not.toHaveBeenCalled();
  });
  it('requires an exact revision, actor, parent chat, fresh grant and current account', async () => {
    const [first, blocked] = await readPersonalGroupFiles('test', PERSON, CHAT);
    for (const args of [[PERSON, CHAT, IMAGE, 'old'], [ACTOR, CHAT, IMAGE, first.revision],
      [PERSON, TOPIC, IMAGE, first.revision], [PERSON, CHAT, SECOND_IMAGE, blocked.revision]] as const) {
      expect(await removePersonalGroupFile('test', args[0], args[1], args[2], args[3], () => true)).toBe('changed');
    }
    expect(await removePersonalGroupFile('test', PERSON, CHAT, IMAGE, first.revision, () => false)).toBe('changed');
    expect(backend.rpc.mock.calls.some(([name]) => name === 'workspace_delete_as')).toBe(false);
    expect(await removePersonalGroupFile('test', PERSON, CHAT, IMAGE, first.revision, () => true)).toBe('removed');
    expect(backend.rpc).toHaveBeenCalledWith('workspace_delete_as', { p_item_id: IMAGE, p_as_user_id: PERSON });
    expect(backend.remove).toHaveBeenCalledWith(['test-front-bytes']);
  });
});

describe('App workspace file operations', () => {
  describe('chat preview folder lookups', () => {
    const root = 'Attachments/gallery';
    const missing = { data: null, error: { hint: 'workspace_folder_not_found', message: 'No such folder' }, status: 400 };
    it('one missing directory answers a burst and repeated requests, without hiding a later retry or another preview', async () => {
      const { files } = fixture();
      const scope = new Map();
      const get = (name: string) => files.besideDocument(CHAT, root + '/' + name, scope);
      backend.rpc.mockReturnValue(missing);
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        const names = Array.from({ length: 58 }, (_, index) => 'asset' + index + '.png');
        for (let wave = 0; wave < 5; wave++) {
          if (wave > 0) vi.advanceTimersByTime(7_000);
          expect(await Promise.all(names.map(get))).toEqual(names.map(() => null));
        }
        expect(backend.rpc).toHaveBeenCalledTimes(1);
        backend.rpc.mockImplementation(originalRpc);
        expect((await files.besideDocument(CHAT, root + '/notes.md', new Map()))?.kind).toBe('text');
        expect((await files.besideDocument(CHAT, 'other/notes.md', scope))?.kind).toBe('text');
        vi.advanceTimersByTime(32_000); // 60s from the first failure, not the last hit
        expect((await get('notes.md'))?.kind).toBe('text');
      } finally {
        vi.useRealTimers();
      }
    });
    it('a missing file, a failed read and a live folder never throttle their siblings', async () => {
      const { files } = fixture();
      const scope = new Map();
      const get = (name: string) => files.besideDocument(CHAT, root + '/' + name, scope);
      expect(await get('late.png')).toBeNull();
      backend.rpc.mockReturnValueOnce(fail('temporary', 503));
      await expect(get('notes.md')).rejects.toThrow('temporary');
      expect((await get('notes.md'))?.kind).toBe('text');
    });
  });
  describe('existing chatFile discovery for New tab', () => {
    const name = '輪廻転生.code-reincarnation.json';
    const manifest = { id: 'code-reincarnation', contributes: { tabs: [{ name: 'main', chatFile: name, opensFiles: { chat: ['.code-reincarnation.json'] } }] } } as never;
    const list = () => fixture().files.appInChat(CHAT, manifest, true);
    const home = '.appdata/code-reincarnation';
    const open = () => fixture().files.appInChat.call({ groupFile: async (_chat: string, itemId: string) => ({ itemId }) } as never, CHAT, manifest);
    // A missing folder is an RPC error even when the caller treats it as an empty list.
    function emptyChat() {
      let created = false;
      const misses: unknown[] = [];
      backend.rpc.mockImplementation((op, args) => {
        if (op === 'workspace_mkdir_as') created = true;
        if (op === 'workspace_list_as' && args.p_folder === home && !created) {
          misses.push(args.p_folder);
          return { data: null, error: { hint: 'workspace_folder_not_found', message: 'No such folder' }, status: 400 };
        }
        return originalRpc(op, args);
      });
      return misses;
    }
    it('checks the exact name once per visit without probing an uncreated App folder', async () => {
      const misses = emptyChat();
      for (let visit = 0; visit < 2; visit++) expect(await list()).toEqual({ files: [] });
      expect(misses).toEqual([]);
      expect(backend.rpc.mock.calls).toEqual(Array.from({ length: 2 }, () => ['workspace_list_as',
        expect.objectContaining({ p_name: name, p_exact: true, p_chat_id: CHAT, p_as_user_id: PERSON })]));
    });
    it('creates the folder only on explicit open, before checking it for a racing file', async () => {
      const misses = emptyChat();
      expect(await open()).toMatchObject({ open: { itemId: DOC } });
      expect(misses).toEqual([]);
      expect(backend.rpc).toHaveBeenCalledWith('workspace_mkdir_as', expect.objectContaining({ p_path: home }));
      expect(backend.rpc).toHaveBeenCalledWith('workspace_create_document_as', expect.objectContaining({ p_folder: FOLDER, p_content: '{}' }));
    });
    it('prefers its own direct file over legacy, nested and other App copies, regardless of directory case', async () => {
      const candidates = [
        { ...document, id: IMAGE, filename: name, path: 'Old/' + name },
        { ...document, id: COPY, filename: name, path: home + '/nested/' + name },
        { ...document, id: SECOND_IMAGE, filename: name, path: home + '-extra/' + name },
        { ...document, filename: name, path: home.toUpperCase() + '/' + name },
      ];
      backend.rpc.mockImplementation((op, args) => op === 'workspace_list_as'
        ? ok(args.p_folder ? [candidates[3]] : candidates) : ok(candidates.filter((item) => item.id === args.p_item_id)));
      expect(await list()).toMatchObject({ files: [{ itemId: DOC }] });
      expect(await open()).toMatchObject({ open: { itemId: DOC } });
      expect(backend.rpc.mock.calls.map(([op]) => op)).not.toContain('workspace_move_as');
    });
    it('returns the existing file of this chat by id without opening or moving it', async () => {
      const path = `.appdata/code-reincarnation/${name}`;
      backend.rpc.mockImplementation((op, args) => op === 'workspace_list_as' && args.p_name === name
        ? ok([{ ...document, filename: name, path }])
        : op === 'workspace_get_as' ? ok([{ ...document, filename: name, path }]) : originalRpc(op, args));
      expect(await list()).toMatchObject({ files: [{ itemId: DOC, name }] });
      expect(backend.document).not.toHaveBeenCalled();
    });
    it('returns no file for an absent name', async () => {
      expect(await list()).toEqual({ files: [] });
    });
    it('can discover a legacy copy without moving it, but not a different App’s private copy', async () => {
      const row = { ...document, filename: name, path: 'Archives/' + name };
      backend.rpc.mockImplementation((op, args) => op === 'workspace_list_as'
        ? ok(args.p_folder ? [] : [row]) : op === 'workspace_get_as' ? ok([row]) : originalRpc(op, args));
      expect(await list()).toMatchObject({ files: [{ itemId: DOC }] });
      row.path = '.appdata/another-app/' + name;
      expect(await list()).toEqual({ files: [] });
      expect(backend.rpc.mock.calls.map(([op]) => op)).not.toContain('workspace_move_as');
    });
    it('leaves an empty group unchanged when New tab asks twice', async () => {
      const made: string[] = [];
      backend.rpc.mockImplementation((op, args) => {
        if (op === 'workspace_create_document_as' || op === 'workspace_mkdir_as') made.push(op);
        return originalRpc(op, args);
      });
      const answers = await Promise.all([list(), list()]);
      expect(made).toEqual([]);
      expect(answers).toEqual([{ files: [] }, { files: [] }]);
      expect(backend.rpc.mock.calls.every(([op]) => op === 'workspace_list_as')).toBe(true);
    });
  });

  it('lists a folder and retained file metadata, then reports named files that are gone', async () => {
    const { files } = fixture();
    const entries = await files.groupFiles(CHAT, { folder: '/Pages/', limit: 5, offset: 2 });
    expect(entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: FOLDER, name: 'Pages', systemRole: 'attachments', childCount: 2 }),
      expect.objectContaining({ id: IMAGE, name: 'front.png', availability: 'available', keep: { expiresAt: null, mine: true } }),
    ]));
    expect(backend.rpc).toHaveBeenCalledWith('workspace_list_as', expect.objectContaining({ p_folder: 'Pages', p_limit: 5, p_offset: 2 }));
    expect(await files.groupChange(CHAT, { ids: [IMAGE, MISSING], all: false })).toMatchObject({ entries: [{ id: IMAGE }], gone: [MISSING] });
    expect(await files.groupChange(CHAT, { ids: [IMAGE, MISSING], all: true })).toMatchObject({ gone: [MISSING] });
    expect(await files.groupEntries(CHAT, [])).toEqual({ entries: [], gone: [] });
  });

  it('provides source chat, search, recent workspace and image viewer results', async () => {
    const { files } = fixture();
    expect(await files.resourceChat(TOPIC, { asAgent: ACTOR })).toBe(CHAT);
    expect(await files.search({ query: 'notes' }, { asAgent: ACTOR })).toMatchObject([{ id: DOC, chatName: 'Notebook', openedAt: AT }]);
    expect(await files.recent({ limit: 1 })).toMatchObject([{ id: DOC }]);
    expect(await files.viewedAmong(CHAT, IMAGE, [SECOND_IMAGE, IMAGE, FOLDER])).toMatchObject([{ itemId: SECOND_IMAGE }, { itemId: IMAGE }]);
    expect(await files.viewedAmong(CHAT, IMAGE, [SECOND_IMAGE])).toEqual([]);
    // Only the images named are read, in one call: never the whole chat's list.
    expect(backend.rpc).toHaveBeenCalledWith('workspace_items_as', expect.objectContaining({ p_chat_id: CHAT, p_item_ids: [SECOND_IMAGE, IMAGE, FOLDER] }));
    expect(backend.rpc).not.toHaveBeenCalledWith('workspace_list_as', expect.anything());
  });

  it('opens the same named live document through its grant and closes its old relay registration', async () => {
    const { files, sync, identities } = fixture();
    expect(sync.onPageRelease).toHaveBeenCalledOnce();
    const target = await files.openTarget(surface, { ref: ref(DOC) });
    expect(target).toMatchObject({ itemId: DOC, file: { document: true }, opening: { actor: PERSON, epoch: 5 } });

    const opened = await files.open(surface, { ref: ref(DOC), deferDetails: true }, target.opening);
    expect(opened).toMatchObject({ docName: `${DOC}@5`, access: 'rw', entry: { id: DOC, detailsPending: true }, self: { name: 'Librarian' } });
    const grant = sync.grant.mock.calls[0]?.[1];
    expect(grant).toMatchObject({ itemId: DOC, access: 'rw', needs: null });
    expect(await grant?.details?.()).toMatchObject({ id: DOC, createdBy: { name: 'Librarian' } });

    expect(await files.reopen(surface, { ref: ref(DOC), readOnly: true })).toMatchObject({ access: 'ro' });
    expect(sync.revoke).toHaveBeenCalledWith(surface.pageId, null, expect.any(Function));
    await files.close(surface, { docName: opened.docName });
    expect(sync.ungrant).toHaveBeenCalledWith(surface.pageId, opened.docName);
    expect(await files.self()).toMatchObject({ name: 'Librarian' });
    expect(identities.mock.calls.some(([, ids]) => ids.includes(PERSON))).toBe(true);
  });

  it('reads Markdown as the caller and grants no live connection without collab_files', async () => {
    offering();
    const { files, sync } = fixture();
    const opened = await files.open(surface, { ref: ref(DOC), deferDetails: true });
    expect(opened).toMatchObject({ docName: '', access: 'ro', documentText: 'note', entry: { id: DOC, createdBy: { name: 'Librarian' } } });
    expect(opened.entry.detailsPending).toBeUndefined();
    expect(backend.document).toHaveBeenCalledExactlyOnceWith('test-account', DOC, null);
    backend.document.mockResolvedValueOnce('');
    expect(await files.open(writer, { ref: ref(DOC) })).toMatchObject({ documentText: '', access: 'ro' });
    expect(backend.document).toHaveBeenLastCalledWith('test-account', DOC, ACTOR);
    expect(sync.ensureFor).not.toHaveBeenCalled();
    expect(sync.grant).not.toHaveBeenCalled();
  });

  it('keeps a failed read distinct from an empty document and respects the App grant', async () => {
    offering();
    const { files, sync } = fixture([]);
    await expect(files.open(writer, { ref: ref(DOC) })).rejects.toMatchObject({ code: 'denied' });
    expect(backend.document).not.toHaveBeenCalled();
    const { ChatFolderReadError } = await import('./chat-folder-text');
    for (const [status, code] of [[403, 'denied'], [404, 'not-found'], [503, 'failed']] as const) {
      backend.document.mockRejectedValueOnce(new ChatFolderReadError('attachments', 'unavailable', status));
      await expect(files.open(surface, { ref: ref(DOC) })).rejects.toMatchObject({ code });
    }
    expect(sync.grant).not.toHaveBeenCalled();
  });

  it('keeps the refusal for a document requiring the live JSON API', async () => {
    offering();
    backend.rpc.mockImplementation((name, args) => name === 'workspace_get_as'
      ? ok([{ ...document, filename: 'data.json', content_type: 'application/json', path: 'data.json' }]) : originalRpc(name, args));
    const { files, sync } = fixture();
    await expect(files.open(surface, { ref: ref(DOC) })).rejects.toMatchObject({ code: 'unavailable', detail: { reason: 'no-live-documents' } });
    expect(backend.document).not.toHaveBeenCalled();
    expect(sync.grant).not.toHaveBeenCalled();
  });

  it('prepares no opening and connects nothing for a document where no document service runs', async () => {
    offering();
    const { files, sync } = fixture();
    const target = await files.openTarget(surface, { ref: ref(DOC) });
    expect(target).toMatchObject({ itemId: DOC, file: { document: true } });
    expect(target.opening).toBeUndefined();
    expect((await files.groupFile(CHAT, DOC)).opening).toBeUndefined();
    expect(sync.ensureFor).not.toHaveBeenCalled();
  });

  it('reports the file location, metadata and active text, and copies it', async () => {
    const { files } = fixture();
    expect(await files.chatOf(DOC)).toBe(CHAT);
    expect(await files.documentPlace(DOC)).toEqual({ chatId: CHAT, path: 'notes.md' });
    expect(await files.documentPlace(FOLDER)).toBeNull();
    expect(await files.payloadMetadata(surface, { ref: ref(DOC) })).toMatchObject({ id: DOC, chat: CHAT, updatedAt: AT, live: true });
    expect(await files.downloadSource(surface, { ref: ref(DOC) })).toEqual({ name: 'notes.md', kind: 'text', text: 'note' });
    expect(await files.copy(surface, { ref: ref(DOC) })).toMatchObject({ id: COPY, name: 'notes (2).md', readOnly: false });
    expect(backend.rpc).toHaveBeenCalledWith('workspace_copy_as', { p_item_id: DOC, p_as_user_id: PERSON, p_name: null, p_folder: null });
  });

  it('keeps the adjacent item identity for the phone to notice when its holder returns', async () => {
    const { files, resolveFile } = fixture();
    const offline = await verifiedFileHandle(new Uint8Array([1]), {
      source: 'local', item_id: IMAGE, host_device_id: 'peer', host_account_id: ACTOR,
      host_project_id: 'project', relative_path: 'front.png', host_online: false,
    });
    const dispose = vi.spyOn(offline, 'dispose');
    resolveFile.mockResolvedValueOnce(offline);
    const beside = await files.besideDocument(CHAT, 'front.png', new Map());
    expect(dispose).toHaveBeenCalledOnce();
    expect(beside).toMatchObject({ kind: 'offline', deviceId: 'peer', itemId: IMAGE });
  });

  // A file kept on its sender's device that this reader cannot reach: the read asks that device to upload it, and the
  // upload is classified as any upload is (gugu-supabase file-upload-settle): Markdown within the live-text limit is a live
  // document from then on. The page that asked opens it as one, not as the bytes the read went for.
  it('opens a kept text file live once the upload its read asked for made it a document', async () => {
    const KEPT = '44444444-4444-4444-8444-44444444444a';
    const text = new TextEncoder().encode('# kept\n');
    const kept = { ...document, id: KEPT, kind: 'file', filename: 'kept.md', path: 'kept.md', size_bytes: text.length, host_device_id: 'peer' };
    let uploaded = false;
    backend.rpc.mockImplementation((name, args) => name === 'workspace_get_as' && args.p_item_id === KEPT
      ? ok([uploaded ? { ...kept, kind: 'document', host_device_id: null, epoch: 7 } : kept]) : originalRpc(name, args));
    const { files, resolveFile, sync } = fixture();
    const handle = await verifiedFileHandle(text, { item_id: KEPT, chat_id: CHAT, file_name: 'kept.md', content_type: 'text/markdown', updated_at: AT });
    resolveFile.mockImplementation(async () => { uploaded = true; return { ...handle, reader: { accountId: PERSON, actorId: PERSON }, revision: { ...handle.revision, source: 'local', host_device_id: 'peer' } }; });
    const opened = await files.open({ ...surface, itemId: KEPT }, { ref: ref(KEPT) });
    expect(opened).toMatchObject({ docName: `${KEPT}@7`, access: 'rw', entry: { id: KEPT } });
    expect(opened.bytes).toBeUndefined();
    expect(sync.grant.mock.calls[0]?.[1]).toMatchObject({ itemId: KEPT, access: 'rw' });
  });

  it('returns bounded path text and a beside-document reader for a stored image', async () => {
    const { files, resolveFile } = fixture();
    expect(await files.readAtPath(CHAT, 'notes.md', 3)).toMatchObject({ state: 'ready', content: '', totalSize: 4, truncated: true });
    expect(await files.readAtPath(CHAT, 'absent.md', 20)).toEqual({ state: 'missing' });
    expect(await files.readAtPath(CHAT, 'notes.md', 20)).toMatchObject({ state: 'ready', content: 'note', totalSize: 4, exact: true });
    expect(await files.besideDocument(CHAT, 'notes.md', new Map())).toEqual({ kind: 'text', text: 'note', contentType: 'text/markdown' });
    expect(await files.readAtPath(CHAT, 'front.png', 20)).toEqual({ state: 'unavailable' });
    const kept = () => verifiedFileHandle(new Uint8Array([1, 2, 3]), {
      item_id: IMAGE, chat_id: CHAT, file_name: 'front.png', content_type: 'image/png',
    });
    const bytes = await kept();
    resolveFile.mockResolvedValueOnce(bytes).mockImplementation(kept);
    const beside = await files.besideDocument(CHAT, 'front.png', new Map());
    expect(beside).toEqual({ kind: 'file', file: bytes, contentType: 'image/png' });
    if (beside?.kind === 'file') await beside.file.dispose();
    expect(await files.readAtPath(CHAT, 'front.png', 20)).toMatchObject({ state: 'ready', content: '', binary: true, totalSize: 3, truncated: false });
  });

  it('creates an object document and can reuse a file already present', async () => {
    const { files } = fixture();
    expect(await files.create(CHAT, { name: 'settings.json', content: '{"open":true}', sourceMessageIds: [MESSAGE] }, { asAgent: ACTOR }))
      .toMatchObject({ name: 'settings.json', contentType: 'application/json' });
    expect(backend.rpc).toHaveBeenCalledWith('workspace_create_document_as', expect.objectContaining({
      p_chat_id: CHAT, p_as_user_id: ACTOR, p_content: '{"open":true}', p_source_message_ids: [MESSAGE],
    }));
    expect(await files.create(CHAT, { name: 'notes.md', content: 'unchanged', ifExists: 'use' })).toMatchObject({ id: DOC });
    await expect(files.create(CHAT, { name: 'settings.json', content: '[' })).rejects.toThrow('That is not valid JSON');
    await expect(files.create(CHAT, { name: 'settings.json', content: '[]' })).rejects.toThrow('A JSON file must hold an object at the top');
  });

  it('reports no path content after a transient resolver or document-service failure', async () => {
    const { files, resolveFile } = fixture();
    backend.document.mockRejectedValueOnce(new Error('Document service offline'));
    expect(await files.readAtPath(CHAT, 'notes.md', 20)).toEqual({ state: 'unavailable' });
    backend.document.mockRejectedValueOnce(new Error('Document service offline'));
    await expect(files.downloadSource(surface, { ref: ref(DOC) })).rejects.toMatchObject({ code: 'failed' });
    resolveFile.mockRejectedValueOnce(new Error('Resolver offline'));
    expect(await files.readAtPath(CHAT, 'front.png', 20)).toEqual({ state: 'unavailable' });
  });

  it('names a folder, moves a file in place and keeps its existing metadata', async () => {
    const { files } = fixture();
    expect(await files.mkdir(CHAT, { path: 'Pages' }, { asAgent: ACTOR })).toMatchObject({ id: FOLDER, childCount: 2 });
    await expect(files.mkdir(CHAT, { path: '/' })).rejects.toMatchObject({ code: 'invalid' });
    expect(await files.rename(writer, { ref: ref(IMAGE), name: 'cover.png' })).toMatchObject({ id: IMAGE, name: 'cover.png', metadata: image.metadata });
    expect(await files.move(writer, { ref: ref(IMAGE), name: 'closing.png', folder: 'Pages' })).toMatchObject({ id: IMAGE, name: 'closing.png' });
    await expect(files.move(writer, { ref: ref(IMAGE) })).rejects.toMatchObject({ code: 'invalid' });
    await expect(files.rename(writer, { ref: ref(IMAGE), name: '  ' })).rejects.toMatchObject({ code: 'invalid' });
  });

  it('asks the keep and delete questions in caller order and removes only the bytes of deleted rows', async () => {
    const { files } = fixture();
    expect(await files.keep(writer, { refs: [ref(IMAGE)], how: 'permanent' })).toEqual({ changed: 1 });
    expect(await files.canDelete(writer, { refs: [ref(FOLDER), ref(IMAGE)] })).toEqual([false, true]);
    expect(await files.canDelete(writer, { refs: [] })).toEqual([]);
    await files.remove(writer, { ref: ref(FOLDER) });
    expect(backend.remove).toHaveBeenCalledExactlyOnceWith(['test-front-bytes']);
    expect(backend.rpc.mock.invocationCallOrder.find((_, i) => backend.rpc.mock.calls[i]?.[0] === 'workspace_delete_as'))
      .toBeLessThan(backend.remove.mock.invocationCallOrder[0]!);
  });

  it('places a stored upload, and a replacement of the content it read, when this device uploads what it sends', async () => {
    const { files, publishFile } = fixture();
    expect(await files.upload(CHAT, [upload], { asAgent: ACTOR, keep: 'temporary' })).toMatchObject([{ id: IMAGE, clashWith: null }]);
    expect(backend.place).toHaveBeenCalledWith(expect.objectContaining({ chat_id: CHAT, keep: 'temporary', file_name: 'front.png' }));
    // An App's upload names no folder: the top, said as "" (never left out, which is the attachments folder).
    expect(publishFile).toHaveBeenCalledExactlyOnceWith(CHAT, { ...upload }, '', ACTOR);

    expect(await files.replace(writer, { ref: ref(IMAGE), file: upload, expectedUpdatedAt: AT })).toMatchObject({ id: IMAGE, updatedAt: LATER });
    expect(backend.place).toHaveBeenCalledWith(expect.objectContaining({ item_id: IMAGE, expected_updated_at: AT }));
    expect(backend.place.mock.calls.at(-1)![0]).not.toHaveProperty('expected_version');
  });

  it('keeps a stored upload on a device that keeps what it sends: nothing goes up', async () => {
    const { files, publishFile } = fixture();
    publishFile.mockResolvedValueOnce({ ...image, kind: 'file' });
    expect(await files.upload(CHAT, [upload], { asAgent: ACTOR })).toMatchObject([{ id: IMAGE }]);
    expect(backend.place).not.toHaveBeenCalled();
  });

  it('sends a read-only new file up, whatever the device keeps: only the attachments service marks it so', async () => {
    const { files, publishFile } = fixture();
    await files.upload(CHAT, [upload], { asAgent: ACTOR, readOnly: true });
    expect(publishFile).not.toHaveBeenCalled();
    expect(backend.place).toHaveBeenCalledWith(expect.objectContaining({ chat_id: CHAT, read_only: true }));
  });

  it('a platform with no publisher (the phone, the web) uploads every file and replacement', async () => {
    const { files } = fixture(undefined, { publisher: false });
    await files.upload(CHAT, [upload], { asAgent: ACTOR });
    await files.replace(writer, { ref: ref(IMAGE), file: upload, expectedUpdatedAt: AT });
    expect(backend.place).toHaveBeenNthCalledWith(1, expect.objectContaining({ chat_id: CHAT, file_name: 'front.png' }));
    expect(backend.place).toHaveBeenNthCalledWith(2, expect.objectContaining({ item_id: IMAGE, expected_updated_at: AT }));
  });

  it('returns the directly published replacement and tells the next writer about a conflict', async () => {
    const { files, publishFile } = fixture();
    publishFile.mockResolvedValueOnce({ ...image, kind: 'file', updated_at: LATER });
    expect(await files.replace(writer, { ref: ref(IMAGE), file: upload, expectedUpdatedAt: AT })).toMatchObject({ updatedAt: LATER });
    expect(publishFile).toHaveBeenCalledExactlyOnceWith(CHAT, { name: 'front.png', contentType: 'image/png', bytes: upload.bytes }, undefined, ACTOR, { next: { itemId: IMAGE, expectedAt: AT } });
    expect(backend.place).not.toHaveBeenCalled();

    publishFile.mockRejectedValueOnce(new Error('File revision conflict'));
    await expect(files.replace(writer, { ref: ref(IMAGE), file: upload, expectedUpdatedAt: AT })).rejects.toMatchObject({ code: 'content-changed' });
    backend.rpc.mockImplementation((name, args) => name === 'workspace_status_as' ? fail('Workspace unavailable') : originalRpc(name, args));
    await expect(files.upload(CHAT, [upload])).rejects.toThrow('Not uploaded: Workspace unavailable');
  });

  it('stops a batch at the file it could not finish', async () => {
    const { files } = fixture();
    backend.place.mockResolvedValueOnce(image).mockRejectedValueOnce(new Error('Store temporarily busy'));
    await expect(files.upload(CHAT, [upload, { ...upload, name: 'back.png' }, { ...upload, name: 'unused.png' }]))
      .rejects.toThrow('Upload stopped at back.png (Store temporarily busy); not uploaded: back.png, unused.png');
    expect(backend.place).toHaveBeenCalledTimes(2);
    expect(backend.place).toHaveBeenNthCalledWith(1, expect.objectContaining({ file_name: 'front.png' }));
    expect(backend.place).toHaveBeenNthCalledWith(2, expect.objectContaining({ file_name: 'back.png' }));
  });

  it('persists workspace view preferences without changing the visible chat list', async () => {
    const { files } = fixture();
    expect(await files.viewPreferences(TOPIC)).toEqual({ showAppData: false });
    expect(await files.viewPreferences(CHAT, true, CHAT)).toEqual({ showAppData: true });
    expect(await files.viewPreferences(TOPIC)).toEqual({ showAppData: true });
    expect(await files.chats()).toEqual([
      { id: CHAT, kind: 'group', name: 'Notebook', lastMessageAt: AT },
      { id: TOPIC, kind: 'topic', name: '', lastMessageAt: null },
    ]);
    expect(await files.members(CHAT, { asAgent: ACTOR })).toMatchObject([{ name: 'Librarian' }, { name: 'Notes agent' }]);
    expect(await files.messageToShow({ id: MESSAGE })).toEqual({ chatId: CHAT, messageId: MESSAGE });
    await expect(files.messageToShow({ id: 'not-a-message' })).rejects.toMatchObject({ code: 'invalid' });
  });
});
