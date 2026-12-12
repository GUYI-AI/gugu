
import * as encoding from 'lib0/encoding';
import { describe, expect, it } from 'vitest';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import { chatForCapabilities } from './bridge-protocol';
import { folderElsewhereRefusal, notOnSessionMachine } from './machine-call';
import { APP_RUNTIME_ENTRY, chatListOptionsOf, FRAME_TYPE, encodeAuthFrame, encodeCloseFrame, encodeSyncUpdateFrame, fileRefOf, injectAppRuntime, isBareFrame, OPEN_AMONG_MAX, openingViewOf, placeKey, placeOf, readAuthAnswer, readCloseFrame, readFrameHead, readSyncStatus, splitRoutingKey, workspaceSession, workspaceTarget, folderWorkspace, workspaceFolder } from './app-runtime-protocol';

const TAG = `<script src="${APP_RUNTIME_ENTRY}"></script>`;

describe('openingViewOf', () => {
  const chat = '6f1c2b84-3d1e-4c3a-9f0e-0a1b2c3d4e5f';
  const workspace = 'folder:d-1//repo/p-1';

  it('keeps chat images in page order, including entries with no chat, and drops duplicates and other places', () => {
    const clicked = { id: 'clicked', chat };
    const among = [
      null, { id: '' }, { id: 7 },
      { id: 'workspace-image', workspace }, { id: 'elsewhere', chat: 'other-chat' },
      { id: 'before' }, clicked, { id: 'before', chat }, { id: 'after', chat },
    ];
    expect(openingViewOf(clicked, { among })).toEqual({ among: ['before', 'clicked', 'after'] });
    expect(openingViewOf({ id: 'clicked' }, { among })).toEqual({ among: ['elsewhere', 'before', 'clicked', 'after'] });
  });

  it('uses only the working copy named by the click', () => {
    const clicked = { id: 'docs/clicked.jpg', workspace };
    const among = [clicked, { id: 'other-copy.jpg', workspace: 'folder:d-1//repo/p-2' }, { id: 'chat.jpg', chat }, { id: 'docs/next.jpg', workspace }];
    expect(openingViewOf(clicked, { among })).toEqual({ among: ['docs/clicked.jpg', 'docs/next.jpg'] });
  });

  it('omits the image list for a name, a missing click, a single distinct image, or a non-array list', () => {
    const clicked = { chat, id: 'clicked' };
    const neighbor = { chat, id: 'neighbor' };
    expect(openingViewOf({ chat, name: 'clicked.jpg' }, { among: [clicked, neighbor] })).toEqual({});
    expect(openingViewOf(clicked, { among: [neighbor, { id: 'other' }] })).toEqual({});
    expect(openingViewOf(clicked, { among: [clicked, clicked] })).toEqual({});
    expect(openingViewOf(clicked, { among: clicked })).toEqual({});
  });

  it.each([0, 275, 549])('keeps a full bounded slice around image %s', (index) => {
    const among = Array.from({ length: 550 }, (_, i) => ({ id: String(i), chat }));
    const start = index === 0 ? 0 : index === 275 ? 25 : 50;
    expect(openingViewOf({ id: String(index), chat }, { among })).toEqual({
      among: among.slice(start, start + OPEN_AMONG_MAX).map(({ id }) => id),
    });
  });

  it('preserves page coordinates and size, independently of the image list', () => {
    const origin = { x: -4, y: 3.5, width: 12, height: 6 };
    expect(openingViewOf({ chat, name: 'clicked.jpg' }, { origin: { ...origin, extra: 1 } })).toEqual({ origin });
  });

  it.each([
    { x: Number.POSITIVE_INFINITY, y: 2, width: 3, height: 4 },
    { x: 1, y: '2', width: 3, height: 4 },
    { x: 1, y: 2, width: 0, height: 4 },
    { x: 1, y: 2, width: 3, height: -4 },
  ])('omits the invalid box %j without omitting eligible images', (origin) => {
    const clicked = { id: 'clicked', chat };
    expect(openingViewOf(clicked, { among: [clicked, { id: 'other', chat }], origin })).toEqual({ among: ['clicked', 'other'] });
  });
});

/** A frame the way the Hocuspocus provider writes one: key, type, then the payload. */
function frame(key: string, type: number, write: (e: encoding.Encoder) => void = () => {}): Uint8Array {
  const e = encoding.createEncoder();
  encoding.writeVarString(e, key);
  encoding.writeVarUint(e, type);
  write(e);
  return encoding.toUint8Array(e);
}

describe('injectAppRuntime', () => {
  it('stamps each page\'s declared API and replaces an older tag without inserting a second runtime', () => {
    const original = '<!doctype html><main>App</main>';
    const legacy = injectAppRuntime(original, 26);
    const modern = injectAppRuntime(original, 27);
    expect(legacy).toContain('data-gugu-api-version="26"');
    expect(modern).toContain('data-gugu-api-version="27"');
    expect(injectAppRuntime(legacy, 27)).toBe(modern);
    expect(injectAppRuntime(modern, 27)).toBe(modern);
  });

  it('puts the runtime right after the doctype, so the page stays in standards mode', () => {
    const out = injectAppRuntime('<!doctype html><html><head><script src="app.js"></script></head></html>');
    expect(out.startsWith(`<!doctype html>${TAG}<html>`)).toBe(true);
    expect(out.indexOf(TAG)).toBeLessThan(out.indexOf('app.js'));
  });

  it('keeps a BOM and whitespace before the doctype where they were', () => {
    const out = injectAppRuntime('\uFEFF\n  <!DOCTYPE HTML>\n<body></body>');
    expect(out).toBe(`\uFEFF\n  <!DOCTYPE HTML>${TAG}\n<body></body>`);
  });

  it('prepends when there is no doctype', () => {
    expect(injectAppRuntime('<p>hi</p>')).toBe(`${TAG}<p>hi</p>`);
  });

  it('is idempotent', () => {
    const once = injectAppRuntime('<!doctype html><p></p>');
    expect(injectAppRuntime(once)).toBe(once);
  });
});


describe('frame heads', () => {
  const key = 'd0c0ffee-0000-4000-8000-000000000001@3\u0000abc123';

  it('reads the routing key and splits the document name from the session', () => {
    const head = readFrameHead(frame(key, FRAME_TYPE.Awareness, (e) => encoding.writeVarUint8Array(e, new Uint8Array([0]))));
    expect(head).toEqual({ key, type: FRAME_TYPE.Awareness, carriesUpdate: false });
    expect(splitRoutingKey(key)).toEqual({ docName: 'd0c0ffee-0000-4000-8000-000000000001@3', hocuspocusSessionId: 'abc123' });
    expect(splitRoutingKey('plain@1')).toEqual({ docName: 'plain@1', hocuspocusSessionId: null });
  });

  it('tells a Sync frame that changes the document from one that does not', () => {
    const doc = new Y.Doc();
    const empty = new Y.Doc();
    doc.getText('content').insert(0, 'hello');

    const step1 = frame(key, FRAME_TYPE.Sync, (e) => syncProtocol.writeSyncStep1(e, doc));
    const update = frame(key, FRAME_TYPE.Sync, (e) => syncProtocol.writeUpdate(e, Y.encodeStateAsUpdate(doc)));
    const fullStep2 = frame(key, FRAME_TYPE.Sync, (e) => syncProtocol.writeSyncStep2(e, doc, Y.encodeStateVector(empty)));
    // What a read-only page answers the server's Step 1 with: nothing it has that the server lacks.
    const emptyStep2 = frame(key, FRAME_TYPE.Sync, (e) => syncProtocol.writeSyncStep2(e, doc, Y.encodeStateVector(doc)));

    expect(readFrameHead(step1)?.carriesUpdate).toBe(false);
    expect(readFrameHead(update)?.carriesUpdate).toBe(true);
    expect(readFrameHead(fullStep2)?.carriesUpdate).toBe(true);
    expect(readFrameHead(emptyStep2)?.carriesUpdate).toBe(false);
  });

  it('returns null for bytes that are not a keyed frame', () => {
    expect(readFrameHead(new Uint8Array([0x80]))).toBeNull();
    expect(readFrameHead(Uint8Array.of(FRAME_TYPE.Ping))).toBeNull();
    expect(isBareFrame(Uint8Array.of(FRAME_TYPE.Ping), FRAME_TYPE.Ping)).toBe(true);
    expect(isBareFrame(Uint8Array.of(FRAME_TYPE.Ping, 0), FRAME_TYPE.Ping)).toBe(false);
  });
});

describe('frames main writes and reads for a will', () => {
  const key = 'docName@1\u0000will-1';

  it('writes Auth, Update and Close the way the provider does', () => {
    expect(encodeAuthFrame(key, '')).toEqual(frame(key, FRAME_TYPE.Auth, (e) => {
      encoding.writeVarUint(e, 0);
      encoding.writeVarString(e, '');
    }));
    const update = Y.encodeStateAsUpdate(new Y.Doc());
    expect(encodeSyncUpdateFrame(key, update)).toEqual(frame(key, FRAME_TYPE.Sync, (e) => syncProtocol.writeUpdate(e, update)));
    expect(encodeCloseFrame(key)).toEqual(frame(key, FRAME_TYPE.Close));
  });

  it('reads the service answers', () => {
    expect(readAuthAnswer(frame(key, FRAME_TYPE.Auth, (e) => encoding.writeVarUint(e, 2)))).toEqual({ key, ok: true });
    expect(
      readAuthAnswer(frame(key, FRAME_TYPE.Auth, (e) => {
        encoding.writeVarUint(e, 1);
        encoding.writeVarString(e, 'stale-epoch:4');
      })),
    ).toEqual({ key, ok: false, reason: 'stale-epoch:4' });
    expect(readSyncStatus(frame(key, FRAME_TYPE.SyncStatus, (e) => encoding.writeVarUint(e, 1)))).toEqual({ key, saved: true });
    expect(readCloseFrame(frame(key, FRAME_TYPE.Close, (e) => encoding.writeVarString(e, 'removed-from-group')))).toEqual({
      key,
      reason: 'removed-from-group',
    });
    // Control: a frame of another type is not mistaken for either.
    expect(readSyncStatus(frame(key, FRAME_TYPE.Close))).toBeNull();
    expect(readAuthAnswer(frame(key, FRAME_TYPE.SyncStatus, (e) => encoding.writeVarUint(e, 1)))).toBeNull();
  });
});

// 真源原则 13: every call names its place or file; where the page is never fills one in.
describe('places and file refs, as a call names them', () => {
  const C1 = '6f1c2b84-3d1e-4c3a-9f0e-0a1b2c3d4e5f';
  it('a place is exactly one of a conversation and a working copy; anything else is invalid, said how', () => {
    expect(placeOf({ chat: C1 })).toEqual({ chat: C1 });
    expect(placeOf({ workspace: 'session:s-1' })).toEqual({ workspace: 'session:s-1' });
    expect(placeOf({ workspace: 'folder:d-1//repo' })).toEqual({ workspace: 'folder:d-1//repo' });
    // API 25: a session and a project are one root now — the old keys are not places; API 72: nor is `project:`.
    for (const bad of [undefined, {}, { chat: '' }, { chat: C1, workspace: 'session:s-1' }, { session: 's-1' }, { project: 'p-1' }, { workspace: 'project:p-1' }, { workspace: 's-1' }, { workspace: '' }, { chat: 7 }]) {
      expect(() => placeOf(bad)).toThrow(expect.objectContaining({ code: 'invalid' }));
    }
    expect(workspaceTarget({ workspace: 'session:s-1' })).toEqual({ session: 's-1' });
    expect(workspaceTarget({ workspace: 'folder:d-1//repo' })).toEqual({ folder: { deviceId: 'd-1', path: '/repo' } });
    expect([workspaceSession({ workspace: 'session:s-1' }), workspaceSession({ workspace: 'folder:d-1//repo' }), workspaceSession(null)]).toEqual(['s-1', null, null]);
  });

  it('a file: an entry or ctx.file, a chat file by its id alone, or a name with its place', () => {
    expect(fileRefOf({ chat: C1, id: 'i-1', name: 'a.json', type: 'json' })).toEqual({ chat: C1, id: 'i-1' });
    expect(fileRefOf({ workspace: 'session:s-1', id: 'docs/TODO.md' })).toEqual({ workspace: 'session:s-1', id: 'docs/TODO.md' });
    expect(fileRefOf({ id: 'i-1' })).toEqual({ id: 'i-1' });
    expect(fileRefOf({ chat: C1, name: 'a.json' })).toEqual({ chat: C1, name: 'a.json' });
    // L1 A group folder's file is its folder's, never a chat file by its id: the place it names stays on it.
    expect(fileRefOf({ workspace: 'folder:d-1//repo', id: 'docs/plan.md', name: 'plan.md' })).toEqual({ workspace: 'folder:d-1//repo', id: 'docs/plan.md' });
    expect(fileRefOf({ workspace: 'folder:d-1//repo', name: 'docs/plan.md' })).toEqual({ workspace: 'folder:d-1//repo', name: 'docs/plan.md' });
    expect(placeKey({ workspace: 'folder:d-1//repo' })).not.toBe(placeKey({ workspace: 'session:d-1//repo' }));
    // A name says nothing of where; a session file's path says nothing of whose.
    for (const bad of ['a.json', { name: 'a.json' }, { workspace: '', id: 'x' }, { chat: '', id: 'x' }, {}]) {
      expect(() => fileRefOf(bad)).toThrow(expect.objectContaining({ code: 'invalid' }));
    }
  });

  // 编号 18 (10-12 片场试演): a program passed on the number people see (咕咕号) as the chat; it reached the chat's rows and
  // came back as the row policy's own words. Every chat-addressed call is refused here, before any row, saying what to pass.
  it('a chat is named by its id: its number, a name or a link is refused before any call, saying what to pass', () => {
    for (const chat of ['211380', 'chat-board', '片场试演', `gugu-chat://${C1}`, ` ${C1}`]) {
      for (const call of [() => placeOf({ chat }), () => fileRefOf({ chat, name: 'a.md' }), () => fileRefOf({ chat, id: 'i-1' })]) {
        expect(call).toThrow(expect.objectContaining({ code: 'invalid', message: expect.stringContaining('format: "gugu-chat"') }));
      }
    }
    // One spelling: an id in capitals is that chat, as the gateway and the folder write it (lower case).
    expect(placeOf({ chat: C1.toUpperCase() })).toEqual({ chat: C1 });
    expect(fileRefOf({ chat: C1.toUpperCase(), name: 'a.md' })).toEqual({ chat: C1, name: 'a.md' });
    expect(fileRefOf({ chat: C1.toUpperCase(), id: 'i-1' })).toEqual({ chat: C1, id: 'i-1' });
  });
});

describe('a group folder as a place', () => {
  it('names its machine and its path there, and nothing else parses as one', () => {
    expect(workspaceFolder({ workspace: folderWorkspace('dev-a', '/home/a/repo') })).toEqual({ deviceId: 'dev-a', path: '/home/a/repo' });
    expect(workspaceFolder({ workspace: folderWorkspace('dev-w', 'C:\\repo') })).toEqual({ deviceId: 'dev-w', path: 'C:\\repo' });
    expect(workspaceTarget({ workspace: 'folder:dev-a//home/a/repo' })).toEqual({ folder: { deviceId: 'dev-a', path: '/home/a/repo' } });
    expect(workspaceFolder({ workspace: 'session:s1' })).toBeNull();
    for (const bad of ['folder:', 'folder:a/', 'folder:/w', 'folder:a']) {
      expect(workspaceFolder({ workspace: bad })).toBeNull();
      expect(() => workspaceTarget({ workspace: bad })).toThrow();
    }
    // Everything after the device is the path, as the mount keeps it.
    expect(workspaceFolder({ workspace: 'folder:a/b/c' })).toEqual({ deviceId: 'a', path: 'b/c' });
  });
});

describe('a group folder elsewhere', () => {
  it('asks for all-machines, and is only read', () => {
    expect(folderElsewhereRefusal('filesList', () => false)).toMatchObject({ code: 'denied', message: expect.stringContaining('files:read:all-machines') });
    expect(folderElsewhereRefusal('filesRead', () => true)).toBeNull();
    expect(folderElsewhereRefusal('filesList', () => true)).toBeNull();
    for (const write of ['filesCreate', 'filesRename', 'filesMove', 'filesRemove', 'filesWriteChunk', 'filesMkdir']) {
      expect(folderElsewhereRefusal(write, () => true), write).toMatchObject({ code: 'denied' });
    }
  });
  it('goes to its machine as a place call, with no session to follow', () => {
    expect(notOnSessionMachine('filesList', { place: { workspace: 'folder:d/w' } })).toBeNull();
    expect(notOnSessionMachine('filesRead', { ref: { workspace: 'folder:d/w', id: 'a' } })).toBeNull();
    expect(notOnSessionMachine('filesList', { place: { chat: 'c' } })).not.toBeNull();
  });
  it('tells a page where a group keeps its folders only if it may read files', () => {
    const chat = { id: 'c', name: 'P', kind: 'group' as const, groupId: 'c', folders: [{ workspace: 'folder:d/w', path: '/p', machine: 'M', online: true }] };
    expect(chatForCapabilities(chat, ['chat:read'])).not.toHaveProperty('folders');
    expect(chatForCapabilities(chat, ['files:read']).folders).toHaveLength(1);
  });
});

describe('chatListOptionsOf: what files.list({ chat, … }) reads besides its place', () => {
  it('passes a folder, folders only, a name, and one page; a working copy takes a folder alone', () => {
    expect(chatListOptionsOf({ chat: 'c', folder: '', limit: 100 }, true)).toEqual({ folder: '', limit: 100 });
    expect(chatListOptionsOf({ chat: 'c', folder: 'Docs', kind: 'folder' }, true)).toEqual({ folder: 'Docs', kind: 'folder' });
    expect(chatListOptionsOf({ chat: 'c', name: ' png ', offset: 200, limit: 200 }, true)).toEqual({ name: 'png', offset: 200, limit: 200 });
    expect(chatListOptionsOf({ chat: 'c' }, true)).toEqual({});
    expect(chatListOptionsOf({ workspace: 'w', folder: 'src' }, false)).toEqual({ folder: 'src' });
  });

  it('refuses what is not one, naming it', () => {
    const refused = (value: unknown, chat = true) => { try { chatListOptionsOf(value, chat); } catch (error) { return error as Error & { code?: string }; } throw new Error('accepted'); };
    expect(refused({ workspace: 'w', limit: 10 }, false)).toMatchObject({ code: 'invalid', message: expect.stringContaining('one folder at a time') });
    expect(refused({ kind: 'file' })).toMatchObject({ code: 'invalid', message: expect.stringContaining("kind: 'folder'") });
    expect(refused({ name: '  ' }).code).toBe('invalid');
    expect(refused({ limit: 0 }).code).toBe('invalid');
    expect(refused({ limit: 1001 }).code).toBe('invalid');
    expect(refused({ limit: 1.5 }).code).toBe('invalid');
    expect(refused({ offset: -1, limit: 1 }).code).toBe('invalid');
    expect(refused({ offset: 10 }).message).toContain('offset, 0 or more, goes with it');
  });
});
