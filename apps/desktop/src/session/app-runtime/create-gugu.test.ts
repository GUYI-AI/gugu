import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { DISPATCH_GONE } from '@shared/extensions/app-dispatch-core';
import { createGugu } from './create-gugu';
import type { filesApi } from './create-gugu-files';
import type { GuguHost } from './host';

type Spy = (...args: unknown[]) => unknown;
type Dispose = () => void;
type FileVerbs = GuguHost['appFiles'];
type FileCall<K extends keyof FileVerbs> = Parameters<NonNullable<FileVerbs[K]>>[0];
type Transfer<K extends keyof FileVerbs> = FileCall<K> & { transferId?: string };
type SelectionMenu = {
  host: unknown;
  release: Mock<Dispose>;
  show: Mock<Spy>;
  remember: Mock<Spy>;
  hold: Mock<() => Mock<Dispose>>;
};

/**
 * What `createGugu(raw, load)` builds today, area by area: the members it copies, codes or leaves out, the order they
 * come in, and each area's guards. The area modules it composes (selection menu, task pages, surfaces, projection, modal)
 * are spies here: what is pinned is which of them it builds, from which host, and in which order.
 */
const parts = vi.hoisted(() => {
  const menus: SelectionMenu[] = [];
  return {
    menus,
    taskPagesApi: vi.fn((..._args: unknown[]) => ({ area: 'task pages' })),
    mountTaskPage: vi.fn((..._args: unknown[]) => 'task page mounted'),
    appSurfacesApi: vi.fn((..._args: unknown[]) => ({ area: 'surfaces' })),
    projectionSources: vi.fn((..._args: unknown[]) => ({ area: 'projection sources' })),
    mountProjection: vi.fn((..._args: unknown[]) => 'projection mounted'),
    createModalApi: vi.fn((..._args: unknown[]) => ({ area: 'modal' })),
  };
});
vi.mock('./selection-menu', () => ({
  selectionMenuApi: (host: unknown) => {
    const release = vi.fn<Dispose>();
    const menu = { host, release, show: vi.fn<Spy>(), remember: vi.fn<Spy>(), hold: vi.fn(() => release) } satisfies SelectionMenu;
    parts.menus.push(menu);
    return menu;
  },
}));
vi.mock('./session-app-pages', () => ({ taskPagesApi: parts.taskPagesApi, mountTaskPage: parts.mountTaskPage }));
vi.mock('./app-surfaces', () => ({ appSurfacesApi: parts.appSurfacesApi }));
vi.mock('./projection-source', () => ({ projectionSources: parts.projectionSources }));
vi.mock('./projection-view', () => ({ mountProjection: parts.mountProjection }));
vi.mock('./modal', () => ({ createModalApi: parts.createModalApi }));

// Chats are named by their id (placeOf refuses anything else).
const CHAT = '0c4a7e10-0000-4000-8000-000000000001';
const WORKSPACE = 'session:s-1';
const ENTRY = { id: 'item-1', chat: CHAT, name: 'a.md' };
const REF = { chat: CHAT, id: 'item-1' };
const MENU = [{ action: 'copy', label: 'Copy' }];

type Files = Required<ReturnType<typeof filesApi>>;
type OpenWithOptions = NonNullable<Parameters<Files['openWith']>[1]>;
// These calls also exercise inputs that the runtime validates, including out-of-contract values.
type TestFiles = Omit<Files, 'onChanged' | 'openWith'> & {
  onChanged(place: unknown, handler: unknown): Dispose;
  openWith(file: unknown, options?: Omit<OpenWithOptions, 'intent' | 'origin'> & {
    intent?: OpenWithOptions['intent'] | 'pinned';
    origin?: Record<string, number | string>;
  }): Promise<void>;
};
type ReaderArea = 'clipboard' | 'messages' | 'chats' | 'prompts' | 'credentials' | 'sessions';
type Request = (...args: unknown[]) => Promise<unknown>;
type Readers = Record<ReaderArea, Record<string, Request>>;
type CodedHost = Pick<GuguHost, 'onFilesChanged' | 'appFiles' | 'reportError'>;
type Api = Readonly<Record<string, unknown>> & Readers & Record<keyof typeof DISPATCH_GONE, () => Promise<never>> & {
  apiVersion: number;
  onContext: unknown;
  getContext: Request;
  files: TestFiles;
  showContextMenu: Request;
  dispatch: Request;
  text(initial?: unknown): Readonly<{ $text: string }>;
  navigation: { go(delta: number): Promise<boolean>; onBack(handler: unknown): Promise<() => Promise<void>> };
  pages: { mount(element: unknown, id: string, options?: object): unknown };
  projection: { mount(element: unknown, id: string, options?: object): unknown };
  bind: { codemirror(view: unknown, file: unknown): unknown; text(view: unknown, file: unknown): unknown };
  codemirror(): Promise<unknown>;
  markdown(): Promise<unknown>;
  bindings: {
    get: Request;
    schedules: Request;
    controlSchedule: Request;
    onSurface(listener: unknown): Dispose;
    onSchedulesChanged(name: unknown, handler: unknown): Dispose;
  };
  cloud: { read: Request; write: Request; on(topic: unknown, event: unknown, handler: unknown): Dispose };
};

/** A page's own halves of `appFiles` (`VerbFacts.hosts`): a program and a background page have none. */
const pageFiles = () => ({
  selectionAction: vi.fn<NonNullable<FileVerbs['selectionAction']>>(async () => undefined),
  download: vi.fn(async (_args: Transfer<'download'>): Promise<unknown> => true),
  downloadStop: vi.fn<NonNullable<FileVerbs['downloadStop']>>(async () => undefined),
  openWith: vi.fn(async (_args: FileCall<'openWith'>) => undefined),
  forward: vi.fn(async (_args: Transfer<'forward'>): Promise<unknown> => undefined),
  reveal: vi.fn<NonNullable<FileVerbs['reveal']>>(async () => undefined),
  openInApps: vi.fn<NonNullable<FileVerbs['openInApps']>>(async () => [{ id: 'code', label: 'Code' }]),
  openIn: vi.fn<NonNullable<FileVerbs['openIn']>>(async () => undefined),
});

/** The files module (`files-entry.ts`) a verb loads: each export a spy answering a marker. */
function filesModule() {
  return {
    openFile: vi.fn(async (_host: unknown, requested: Promise<unknown>) => ({ opened: await requested })),
    listEntries: vi.fn(async (..._args: unknown[]) => ['listed']),
    searchEntries: vi.fn(async (..._args: unknown[]) => ['found']),
    recentEntries: vi.fn(async (..._args: unknown[]) => ['recent']),
    createFile: vi.fn(async (..._args: unknown[]) => 'created'),
    removeFile: vi.fn(async (..._args: unknown[]) => 'removed'),
    renameFile: vi.fn(async (..._args: unknown[]) => 'renamed'),
    makeFolder: vi.fn(async (..._args: unknown[]) => 'made'),
    moveFile: vi.fn(async (..._args: unknown[]) => 'moved'),
    bindText: vi.fn((..._args: unknown[]) => 'text binding'),
  };
}

/** A host bridge as a preload hands it over (each member a spy), `host` adding members after these, and the gugu on it. */
function build<
  Host extends Record<string, unknown> = Record<never, never>,
  AppFiles extends Record<string, unknown> = Record<never, never>,
  Load extends Record<string, unknown> = Record<never, never>,
>(options: { host?: Host; appFiles?: AppFiles; load?: Load } = {}) {
  // Omitted overrides infer the empty default type. Object spread skips them at runtime.
  const raw = {
    apiVersion: 23,
    reportError: vi.fn(async (_message: string) => undefined),
    onFilesChanged: vi.fn((_hear: (watchId: string, change: unknown) => void) => () => undefined),
    appFiles: {
      open: vi.fn(async (_args: FileCall<'open'>) => ({ entry: ENTRY, selectionMenu: MENU })),
      keep: vi.fn(async (_args: FileCall<'keep'>) => ({ changed: 1 })),
      watch: vi.fn(async (_args: FileCall<'watch'>) => undefined),
      viewPreferences: vi.fn(async (_args: FileCall<'viewPreferences'>) => ({ showAppData: true })),
      replace: vi.fn(async (_args: FileCall<'replace'>) => ENTRY),
      readText: vi.fn(async (_args: FileCall<'readText'>): Promise<unknown> => ({ text: 'hi' })),
      exists: vi.fn(async (_args: FileCall<'exists'>) => true),
      draft: vi.fn(async (_args: FileCall<'draft'>) => null),
      writeText: vi.fn(async (_args: FileCall<'writeText'>) => ({ entry: ENTRY })),
      canDelete: vi.fn(async (_args: FileCall<'canDelete'>) => [true]),
      copy: vi.fn(async (_args: FileCall<'copy'>) => ENTRY),
      upload: vi.fn(async (_args: FileCall<'upload'>) => [ENTRY]),
      writeChunk: vi.fn(async (part: { offset: number; data: string; final: boolean }) =>
        ({ received: part.offset + atob(part.data).length, ...(part.final ? { entry: ENTRY } : {}) })),
      ...options.appFiles!,
    },
    ...options.host!,
  };
  const module = filesModule();
  const load = { files: vi.fn(async () => module), ...options.load! };
  const gugu = createGugu(raw as never, load as never) as Api;
  const menu = parts.menus.at(-1)!;
  return { raw, module, load, gugu, menu, host: menu.host as CodedHost };
}

/** The download-progress event of a host: `tell` it as the host would. */
function progressChannel() {
  const hearers = new Set<(id: string, done: number, total: number) => void>();
  const off = vi.fn<Dispose>();
  const onDownloadProgress = vi.fn((hear: (id: string, done: number, total: number) => void) => {
    hearers.add(hear);
    return () => { hearers.delete(hear); off(); };
  });
  return { onDownloadProgress, off, tell: (id: string, done: number, total: number) => hearers.forEach((hear) => hear(id, done, total)) };
}

/** A call the host answers later: `answer` settles it. */
function later(mock: { mockImplementationOnce(fn: () => Promise<unknown>): unknown }) {
  let answer!: (value: unknown) => void;
  mock.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
  return (value: unknown) => answer(value);
}

/** A rejection as an App sees it: an Error with `code`. */
async function refused(pending: Promise<unknown>): Promise<{ code?: string; message: string }> {
  const reason = await pending.then(() => { throw new Error('expected a rejection'); }, (error: unknown) => error);
  expect(reason).toBeInstanceOf(Error);
  const { code, message } = reason as Error & { code?: string };
  return { code, message };
}

const stringMatcher = (): unknown => expect.any(String);
const mockValue = (result: { value: unknown }): unknown => result.value;

function isRetiredDispatch(name: string): name is keyof typeof DISPATCH_GONE {
  return Object.hasOwn(DISPATCH_GONE, name);
}

function thrown(run: () => unknown): { code?: string; message: string } {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(Error);
    const { code, message } = error as Error & { code?: string };
    return { code, message };
  }
  throw new Error('expected a throw');
}

/** What a preload rejects with: a plain `{ code, message }`, which contextBridge would strip from an Error. */
const bridgeRefusal = (code: string, message: string) => () => Promise.reject({ code, message });
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  vi.clearAllMocks();
  parts.menus.length = 0;
});

describe('the gugu object', () => {
  it('lists its members in one order, the host’s first, then each area', () => {
    const { gugu } = build({
      host: {
        getContext: vi.fn(async () => ({})), showContextMenu: vi.fn(async () => null), dispatch: vi.fn(async () => undefined),
        onContext: vi.fn<Spy>(), themeColors: { accent: '#000' }, theme: 'dark', framed: true,
        navigationGo: vi.fn<Spy>(), navigationClaimBack: vi.fn<Spy>(), onBack: vi.fn<Spy>(),
        pages: {}, onTaskPage: vi.fn<Spy>(), surfaces: {}, onSurface: vi.fn<Spy>(), projection: {}, onProjection: vi.fn<Spy>(),
        modal: {}, onModalFocus: vi.fn<Spy>(),
        clipboard: { writeText: vi.fn<Spy>() }, bindings: { get: vi.fn<Spy>() }, onSchedulesChanged: vi.fn<Spy>(),
        messages: { history: vi.fn<Spy>(), search: vi.fn<Spy>() }, chats: { list: vi.fn<Spy>(), members: vi.fn<Spy>() },
        prompts: { list: vi.fn<Spy>(), save: vi.fn<Spy>(), delete: vi.fn<Spy>() }, credentials: { read: vi.fn<Spy>(), write: vi.fn<Spy>() },
        sessions: { index: vi.fn<Spy>(), read: vi.fn<Spy>() }, cloud: { read: vi.fn<Spy>() }, onCloudHeard: vi.fn<Spy>(),
        onDownloadProgress: vi.fn<Spy>(),
      },
      appFiles: pageFiles(),
      load: { codemirror: vi.fn<Spy>(), markdown: vi.fn<Spy>() },
    });
    expect(Object.keys(gugu)).toEqual([
      'apiVersion', 'reportError', 'getContext', 'showContextMenu', 'dispatch', 'onContext', 'themeColors',
      'files', 'navigation', 'pages', 'surfaces', 'projection', 'modal', 'compose', 'send', 'messageAgent', 'spawnAgent', 'text',
      'bind', 'codemirror', 'clipboard', 'bindings', 'messages', 'chats', 'prompts', 'credentials', 'sessions', 'cloud',
      'markdown',
    ]);
    expect(Object.keys(gugu.files)).toEqual([
      'showSelection', 'showSelectionBar', 'open', 'list', 'search', 'recent', 'create', 'remove', 'rename', 'keep', 'mkdir', 'rules', 'setRules', 'move', 'onChanged',
      'viewPreferences', 'replace', 'copy', 'draft', 'draftWithBase', 'readText', 'exists', 'writeText', 'canDelete', 'upload',
      'download', 'openWith', 'forward', 'reveal', 'openInApps', 'openIn',
    ]);
    expect(Object.isFrozen(gugu)).toBe(true);
    expect(Object.isFrozen(gugu.files)).toBe(true);
  });

  it('is smaller on a program: no page halves, no editor, no markdown', () => {
    const { gugu } = build({ host: { program: true } });
    expect(Object.keys(gugu)).toEqual(['apiVersion', 'reportError', 'files', 'compose', 'send', 'messageAgent', 'spawnAgent', 'text']);
    expect(Object.keys(gugu.files)).toEqual([
      'open', 'list', 'search', 'recent', 'create', 'remove', 'rename', 'keep', 'mkdir', 'rules', 'setRules', 'move', 'onChanged', 'viewPreferences',
      'replace', 'copy', 'draft', 'draftWithBase', 'readText', 'exists', 'writeText', 'canDelete', 'upload',
    ]);
  });

  it('copies the host’s members: request verbs coded, the rest as they are, its own halves left out', async () => {
    const onContext = vi.fn<Spy>();
    const halves = {
      navigationClaimBack: vi.fn<Spy>(), onBack: vi.fn<Spy>(), framed: true, theme: 'light',
      onDownloadProgress: vi.fn<Spy>(), onCloudHeard: vi.fn<Spy>(), onSchedulesChanged: vi.fn<Spy>(), onModalFocus: vi.fn<Spy>(), onProjection: vi.fn<Spy>(),
      onProjectionSource: vi.fn<Spy>(), onTaskPage: vi.fn<Spy>(), onSurface: vi.fn<Spy>(),
    };
    const { gugu, raw } = build({ host: { getContext: vi.fn(bridgeRefusal('denied', 'not yours')), onContext, ...halves } });
    expect(gugu.apiVersion).toBe(23);
    expect(gugu.onContext).toBe(onContext);
    expect(gugu.getContext).not.toBe(raw.getContext);
    expect(await refused(gugu.getContext('x'))).toEqual({ code: 'denied', message: 'not yours' });
    expect(raw.getContext).toHaveBeenCalledWith('x');
    for (const half of ['appFiles', 'onFilesChanged', ...Object.keys(halves)]) expect(gugu).not.toHaveProperty(half);
  });

  it('builds every area on one host: the raw one with reportError and appFiles coded', async () => {
    const { gugu, raw, host, module } = build();
    expect(host).not.toBe(raw);
    expect(host.onFilesChanged).toBe(raw.onFilesChanged);
    expect(host.appFiles).not.toBe(raw.appFiles);
    expect(Object.keys(host.appFiles)).toEqual(Object.keys(raw.appFiles));
    raw.reportError.mockImplementationOnce(bridgeRefusal('invalid', 'too long'));
    expect(await refused(host.reportError('m'))).toEqual({ code: 'invalid', message: 'too long' });
    raw.appFiles.exists.mockImplementationOnce(bridgeRefusal('not-found', 'gone'));
    expect(await refused(host.appFiles.exists!({ ref: REF }))).toEqual({ code: 'not-found', message: 'gone' });
    await gugu.files.list({ chat: CHAT });
    expect(module.listEntries.mock.calls[0]![0]).toBe(host);
  });

  it('answers the calls of before apiVersion 15 with where they went, over a host member of the same name', async () => {
    const send = vi.fn<Spy>();
    const { gugu } = build({ host: { send } });
    expect(Object.keys(gugu)).toEqual(['apiVersion', 'reportError', 'send', 'files', 'compose', 'messageAgent', 'spawnAgent', 'text']);
    for (const [gone, why] of Object.entries(DISPATCH_GONE)) {
      if (!isRetiredDispatch(gone)) throw new Error(`Unknown retired dispatch verb: ${gone}`);
      expect(await refused(gugu[gone]())).toEqual({ code: 'invalid', message: why });
    }
    expect(send).not.toHaveBeenCalled();
  });

  it('makes collaborative text: { $text }, frozen; anything but a string is invalid', () => {
    const { gugu } = build();
    expect(gugu.text()).toEqual({ $text: '' });
    const text = gugu.text('hello');
    expect(text).toEqual({ $text: 'hello' });
    expect(Object.isFrozen(text)).toBe(true);
    expect(thrown(() => gugu.text(5))).toMatchObject({ code: 'invalid' });
  });
});

describe('gugu.files: open', () => {
  it('asks the host, then the files module; a page defers the details, the selection menu keeps the file’s table', async () => {
    const { gugu, raw, module, load, menu, host } = build();
    await expect(gugu.files.open(ENTRY)).resolves.toEqual({ opened: { entry: ENTRY, selectionMenu: MENU } });
    expect(raw.appFiles.open.mock.calls[0]![0]).toStrictEqual({ ref: REF, deferDetails: true });
    expect(module.openFile.mock.calls[0]![0]).toBe(host);
    expect(load.files).toHaveBeenCalledTimes(1);
    expect(menu.remember).toHaveBeenCalledWith(ENTRY, MENU);
  });

  it('opens a file as it is now, read-only when asked', async () => {
    const { gugu, raw } = build({ host: { program: true } });
    await gugu.files.open({ ...ENTRY, type: 'pdf' });
    await gugu.files.open({ ...ENTRY, type: 'text' }, { readOnly: true });
    await gugu.files.open({ ...REF, entry: { type: 'image' } }, { readOnly: false });
    expect(raw.appFiles.open.mock.calls.map(([args]) => args)).toStrictEqual([
      { ref: REF },
      { ref: REF, readOnly: true },
      { ref: REF },
    ]);
  });

  it('rejects at once on the host’s refusal, while the files module is still loading', async () => {
    const { gugu } = build({
      appFiles: { open: vi.fn(bridgeRefusal('denied', 'no files:read')) },
      load: { files: vi.fn(() => new Promise(() => undefined)) },
    });
    expect(await refused(gugu.files.open(ENTRY))).toEqual({ code: 'denied', message: 'no files:read' });
  });

  it('refuses what is not a file', async () => {
    const { gugu, raw } = build();
    expect(await refused(gugu.files.open('a.md'))).toMatchObject({ code: 'invalid' });
    expect(raw.appFiles.open).not.toHaveBeenCalled();
  });
});

describe('gugu.files: through the files module', () => {
  it('hands each verb to the module with the host, loading it for each call', async () => {
    const { gugu, module, load, host } = build();
    expect(await gugu.files.list({ chat: CHAT })).toEqual(['listed']);
    expect(await gugu.files.search({ query: 'a' })).toEqual(['found']);
    expect(await gugu.files.recent({ limit: 2 })).toEqual(['recent']);
    expect(await gugu.files.create({ chat: CHAT, name: 'b.md' }, 'text', { ifExists: 'use' })).toBe('created');
    expect(await gugu.files.remove(ENTRY)).toBe('removed');
    expect(await gugu.files.rename(ENTRY, 'c.md')).toBe('renamed');
    expect(await gugu.files.mkdir({ chat: CHAT, path: 'docs' })).toBe('made');
    expect(await gugu.files.move(ENTRY, { folder: 'docs' })).toBe('moved');
    expect(module.listEntries).toHaveBeenCalledWith(host, { chat: CHAT });
    expect(module.searchEntries).toHaveBeenCalledWith(host, { query: 'a' });
    expect(module.recentEntries).toHaveBeenCalledWith(host, { limit: 2 });
    expect(module.createFile).toHaveBeenCalledWith(host, { chat: CHAT, name: 'b.md' }, 'text', { ifExists: 'use' });
    expect(module.removeFile).toHaveBeenCalledWith(host, ENTRY);
    expect(module.renameFile).toHaveBeenCalledWith(host, ENTRY, 'c.md');
    expect(module.makeFolder).toHaveBeenCalledWith(host, { chat: CHAT, path: 'docs' });
    expect(module.moveFile).toHaveBeenCalledWith(host, ENTRY, { folder: 'docs' });
    expect(load.files).toHaveBeenCalledTimes(8);
  });
});

describe('gugu.files: straight to the host', () => {
  it('keeps one file or several; none, or what is not a file, is invalid', async () => {
    const { gugu, raw } = build();
    await expect(gugu.files.keep(ENTRY, 'temporary')).resolves.toEqual({ changed: 1 });
    await gugu.files.keep([ENTRY, { chat: CHAT, id: 'item-2' }], 'permanent');
    expect(raw.appFiles.keep.mock.calls).toEqual([
      [{ refs: [REF], how: 'temporary' }],
      [{ refs: [REF, { chat: CHAT, id: 'item-2' }], how: 'permanent' }],
    ]);
    expect(await refused(gugu.files.keep([], 'temporary'))).toEqual({ code: 'invalid', message: 'Give one file or more' });
    expect(await refused(gugu.files.keep(['a.md'], 'temporary'))).toMatchObject({ code: 'invalid' });
    expect(raw.appFiles.keep).toHaveBeenCalledTimes(2);
  });

  it('reads and sets a place’s view preferences; what is not a place is invalid', async () => {
    const { gugu, raw } = build();
    await expect(gugu.files.viewPreferences({ chat: CHAT }, { showAppData: true })).resolves.toEqual({ showAppData: true });
    expect(raw.appFiles.viewPreferences).toHaveBeenCalledWith({ place: { chat: CHAT }, showAppData: true });
    expect(await refused(gugu.files.viewPreferences({ chat: 'not-an-id' }))).toMatchObject({ code: 'invalid' });
  });

  it('replaces a file with a Blob’s bytes, with the stamp it expects', async () => {
    const { gugu, raw } = build();
    await gugu.files.replace(ENTRY, new Blob(['new'], { type: 'text/plain' }));
    await gugu.files.replace(ENTRY, new Blob(['newer']), { expectedUpdatedAt: 'then' });
    const [first, second] = raw.appFiles.replace.mock.calls.map(([args]) => args);
    expect(first).toMatchObject({ ref: REF, file: { name: '', contentType: 'text/plain' }, expectedUpdatedAt: null });
    expect(new TextDecoder().decode(first.file.bytes)).toBe('new');
    expect(second).toMatchObject({ ref: REF, file: { name: '', contentType: '' }, expectedUpdatedAt: 'then' });
    expect(await refused(gugu.files.replace(ENTRY, 'text'))).toMatchObject({ code: 'invalid' });
    expect(raw.appFiles.replace).toHaveBeenCalledTimes(2);
  });

  it('reads text whole, up to maxBytes, following progress only where the host tells it', async () => {
    const progress = progressChannel();
    const plain = build();
    await expect(plain.gugu.files.readText(ENTRY, { onProgress: vi.fn<Spy>() })).resolves.toEqual({ text: 'hi' });
    await plain.gugu.files.readText(ENTRY, { maxBytes: 10 });
    expect(plain.raw.appFiles.readText.mock.calls).toStrictEqual([[{ ref: REF }], [{ ref: REF, maxBytes: 10 }]]);

    const { gugu, raw } = build({ host: { onDownloadProgress: progress.onDownloadProgress } });
    const answer = later(raw.appFiles.readText);
    const onProgress = vi.fn<(done: number, total: number) => void>();
    const reading = gugu.files.readText(ENTRY, { onProgress });
    const { transferId } = raw.appFiles.readText.mock.calls[0]![0];
    expect(raw.appFiles.readText.mock.calls[0]![0]).toStrictEqual({ ref: REF, transferId: stringMatcher() });
    progress.tell('another', 1, 9);
    progress.tell(transferId!, 2, 9);
    expect(onProgress.mock.calls).toEqual([[2, 9]]);
    expect(progress.off).not.toHaveBeenCalled();
    answer({ text: 'whole' });
    await expect(reading).resolves.toEqual({ text: 'whole' });
    expect(progress.off).toHaveBeenCalledTimes(1);
  });

  it('asks whether a file exists, its draft, writes text, may delete, copies it', async () => {
    const { gugu, raw } = build();
    await expect(gugu.files.exists(ENTRY)).resolves.toBe(true);
    await gugu.files.draft(ENTRY);
    await gugu.files.draft(ENTRY, null);
    await gugu.files.draft(ENTRY, 'unsaved');
    await expect(gugu.files.writeText(ENTRY, 'saved')).resolves.toEqual({ entry: ENTRY });
    await expect(gugu.files.canDelete([ENTRY])).resolves.toEqual([true]);
    await expect(gugu.files.copy(ENTRY, { name: 'mine.md' })).resolves.toEqual(ENTRY);
    expect(raw.appFiles.exists).toHaveBeenCalledWith({ ref: REF });
    expect(raw.appFiles.draft.mock.calls).toStrictEqual([[{ ref: REF }], [{ ref: REF, text: null }], [{ ref: REF, text: 'unsaved' }]]);
    expect(raw.appFiles.writeText).toHaveBeenCalledWith({ ref: REF, text: 'saved' });
    expect(raw.appFiles.canDelete).toHaveBeenCalledWith({ refs: [REF] });
    expect(raw.appFiles.copy).toHaveBeenCalledWith({ ref: REF, name: 'mine.md' });
    expect(await refused(gugu.files.exists({ name: 'nowhere' }))).toMatchObject({ code: 'invalid' });
  });

  it('sends a draft with what it was typed against as two calls, the second only while it is not held', async () => {
    let held = false;
    const { gugu, raw } = build({ appFiles: { draft: vi.fn(async (args: FileCall<'draft'>) => {
      if (args.base !== undefined) held = true;
      return args.text === undefined ? null : !held;
    }) } });
    await gugu.files.draft(ENTRY, 'typed', { base: 'file' });
    await gugu.files.draft(ENTRY, 'typed more', { base: 'file' });
    const [text, base, more] = raw.appFiles.draft.mock.calls.map(([args]) => args);
    expect(raw.appFiles.draft).toHaveBeenCalledTimes(3);
    expect(text).toStrictEqual({ ref: REF, text: 'typed', baseId: expect.any(String) });
    expect(base).toStrictEqual({ ref: REF, base: 'file', baseId: text!.baseId });
    expect(more).toStrictEqual({ ref: REF, text: 'typed more', baseId: text!.baseId });
  });
});

describe('gugu.files: onChanged', () => {
  it('keeps a host watch per call, hears its own changes, and lets go once', async () => {
    let hear!: (watchId: string, change: unknown) => void;
    const { gugu, raw } = build();
    raw.onFilesChanged.mockImplementation((fn: typeof hear) => { hear = fn; return () => undefined; });
    expect(thrown(() => gugu.files.onChanged({ chat: CHAT }, 'not a function'))).toMatchObject({ code: 'invalid' });
    const handler = vi.fn<Spy>();
    const off = gugu.files.onChanged({ chat: CHAT, id: 'item-1' }, handler);
    gugu.files.onChanged({ workspace: WORKSPACE, folder: '.spec', id: 'notes.md' }, vi.fn<Spy>());
    expect(raw.onFilesChanged).toHaveBeenCalledTimes(1);
    // The refused call above took a watch id too: the first watch is the second.
    expect(raw.appFiles.watch.mock.calls).toStrictEqual([
      [{ watchId: '2', place: { chat: CHAT }, on: true }],
      [{ watchId: '3', place: { workspace: WORKSPACE, folder: '.spec', id: 'notes.md' }, on: true }],
    ]);
    hear('2', { changed: ['a.md'] });
    hear('9', { changed: ['b.md'] });
    expect(handler.mock.calls).toEqual([[{ changed: ['a.md'] }]]);
    off();
    off();
    await settle();
    expect(raw.appFiles.watch).toHaveBeenLastCalledWith({ watchId: '2', place: { chat: CHAT }, on: false });
    expect(raw.appFiles.watch).toHaveBeenCalledTimes(3);
    hear('2', { changed: ['a.md'] });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(thrown(() => gugu.files.onChanged({ chat: 'not-an-id' }, handler))).toMatchObject({ code: 'invalid' });
  });

  it('reports a watch the host refuses as the App’s error', async () => {
    const { gugu, raw } = build({ appFiles: { watch: vi.fn(bridgeRefusal('denied', 'no files:read')) } });
    gugu.files.onChanged({ chat: CHAT }, vi.fn<Spy>())();
    await settle();
    expect(raw.reportError.mock.calls).toEqual([[`gugu.files.onChanged(chat:${CHAT}): no files:read`]]);
  });
});

describe('gugu.files: upload', () => {
  it('opens the person’s picker for a place, into a folder, kept as asked', async () => {
    const { gugu, raw } = build();
    await expect(gugu.files.upload({ chat: CHAT })).resolves.toEqual([ENTRY]);
    await gugu.files.upload({ chat: CHAT, folder: ' docs ' }, undefined, { sourceMessageIds: ['m-1'], keep: 'temporary' });
    expect(raw.appFiles.upload.mock.calls).toStrictEqual([
      [{ place: { chat: CHAT }, sourceMessageIds: undefined }],
      [{ place: { chat: CHAT }, sourceMessageIds: ['m-1'], folder: 'docs', keep: 'temporary' }],
    ]);
  });

  it('sends a chat the bytes of named Blobs; nameless ones, none, a bad folder or place are invalid', async () => {
    const { gugu, raw } = build();
    await gugu.files.upload({ chat: CHAT }, new File(['hi'], 'a.txt', { type: 'text/plain' }));
    const [{ files }] = raw.appFiles.upload.mock.calls[0]!;
    expect(files).toMatchObject([{ name: 'a.txt', contentType: 'text/plain' }]);
    expect(new TextDecoder().decode(files![0].bytes)).toBe('hi');
    expect(await refused(gugu.files.upload({ chat: CHAT }, new Blob(['x'])))).toMatchObject({ code: 'invalid' });
    expect(await refused(gugu.files.upload({ chat: CHAT }, []))).toMatchObject({ code: 'invalid' });
    expect(await refused(gugu.files.upload({ chat: CHAT, folder: 5 }, new File(['x'], 'x.txt')))).toMatchObject({ code: 'invalid' });
    expect(await refused(gugu.files.upload({ chat: 'not-an-id' }))).toMatchObject({ code: 'invalid' });
    expect(raw.appFiles.upload).toHaveBeenCalledTimes(1);
  });

  it('writes into a working copy in parts, under its folder', async () => {
    const { gugu, raw } = build();
    await expect(gugu.files.upload({ workspace: WORKSPACE, folder: 'docs' }, [new File(['hi'], 'a.txt')])).resolves.toEqual([ENTRY]);
    expect(raw.appFiles.writeChunk).toHaveBeenCalledTimes(1);
    expect(raw.appFiles.writeChunk.mock.calls[0]![0]).toMatchObject({
      place: { workspace: WORKSPACE }, path: 'docs/a.txt', offset: 0, data: btoa('hi'), total: 2, final: true, expectedEtag: null,
    });
    expect(await refused(gugu.files.upload({ workspace: WORKSPACE }, new Blob(['x'])))).toMatchObject({ code: 'invalid' });
    expect(raw.appFiles.upload).not.toHaveBeenCalled();
  });
});

describe('gugu.files: a page’s gesture halves', () => {
  it('has download and openWith only with both halves, forward and the rest each with its own', () => {
    const { gugu } = build({ appFiles: { download: vi.fn<Spy>(), forward: vi.fn<Spy>() } });
    expect(Object.keys(gugu.files).slice(-2)).toEqual(['upload', 'forward']);
  });

  it('downloads one file, a folder or several, following progress and stopping on the signal', async () => {
    const progress = progressChannel();
    const { gugu, raw } = build({ host: { onDownloadProgress: progress.onDownloadProgress }, appFiles: pageFiles() });
    await gugu.files.download([ENTRY, { chat: CHAT, id: 'item-2' }]);
    await gugu.files.download(ENTRY);
    await gugu.files.download({ ...ENTRY, type: 'folder' });
    expect(raw.appFiles.download.mock.calls).toStrictEqual([
      [{ refs: [REF, { chat: CHAT, id: 'item-2' }] }], [{ ref: REF }], [{ ref: REF, folder: true }],
    ]);

    const finished = new AbortController();
    const answer = later(raw.appFiles.download);
    const onProgress = vi.fn<(done: number, total: number) => void>();
    const saving = gugu.files.download(ENTRY, { onProgress, signal: finished.signal });
    const { transferId } = raw.appFiles.download.mock.calls[3]![0];
    expect(raw.appFiles.download.mock.calls[3]![0]).toStrictEqual({ ref: REF, transferId: stringMatcher() });
    progress.tell(transferId!, 3, 4);
    expect(onProgress).toHaveBeenCalledWith(3, 4);
    answer(true);
    await expect(saving).resolves.toBe(true);
    expect(progress.off).toHaveBeenCalledTimes(1);
    finished.abort();
    expect(raw.appFiles.downloadStop).not.toHaveBeenCalled();

    const stopped = new AbortController();
    const stopAnswer = later(raw.appFiles.download);
    const stopping = gugu.files.download(ENTRY, { signal: stopped.signal });
    const second = raw.appFiles.download.mock.calls[4]![0].transferId;
    stopped.abort();
    expect(raw.appFiles.downloadStop).toHaveBeenCalledWith({ transferId: second });
    stopAnswer(false);
    await expect(stopping).resolves.toBe(false);
    expect(await refused(gugu.files.download('a.md'))).toMatchObject({ code: 'invalid' });
  });

  it('opens with another App: a working copy’s folder as it is, a file with its name and the options it carries', async () => {
    const { gugu, raw } = build({ appFiles: pageFiles() });
    const folder = { workspace: WORKSPACE, folder: 'docs' };
    await gugu.files.openWith(folder);
    expect(raw.appFiles.openWith.mock.calls[0]![0].ref).toBe(folder);
    await gugu.files.openWith(ENTRY);
    await gugu.files.openWith(ENTRY, {
      ask: true, at: { line: '3' }, peek: true, tab: undefined, intent: 'pinned', viewState: { scroll: 1 },
      among: [ENTRY, { id: 'item-2', workspace: WORKSPACE }, { name: 'no id' }], origin: { x: 1, y: '2', width: 3, height: 4 },
    });
    await gugu.files.openWith(ENTRY, { ask: false, peek: false, among: [] });
    expect(raw.appFiles.openWith.mock.calls.slice(1).map(([args]: [FileCall<'openWith'>]) => args)).toStrictEqual([
      { ref: REF, fileName: 'a.md' },
      {
        ref: REF, fileName: 'a.md', viewState: { scroll: 1 }, ask: true, at: { line: '3' }, peek: true, tab: undefined, intent: 'pinned',
        among: [{ id: 'item-1', chat: CHAT }, { id: 'item-2', workspace: WORKSPACE }], origin: { x: 1, y: 2, width: 3, height: 4 },
      },
      { ref: REF, fileName: 'a.md' },
    ]);
    expect(await refused(gugu.files.openWith('a.md'))).toMatchObject({ code: 'invalid' });
  });

  it('forwards files, following a working copy’s read as a download', async () => {
    const progress = progressChannel();
    const { gugu, raw } = build({ host: { onDownloadProgress: progress.onDownloadProgress }, appFiles: pageFiles() });
    await gugu.files.forward(ENTRY);
    expect(raw.appFiles.forward.mock.calls[0]![0]).toStrictEqual({ refs: [REF] });
    const signal = new AbortController();
    const answer = later(raw.appFiles.forward);
    const onProgress = vi.fn<(done: number, total: number) => void>();
    const forwarding = gugu.files.forward([ENTRY], { onProgress, signal: signal.signal });
    const { transferId } = raw.appFiles.forward.mock.calls[1]![0];
    expect(raw.appFiles.forward.mock.calls[1]![0]).toStrictEqual({ refs: [REF], transferId: stringMatcher() });
    progress.tell(transferId!, 1, 2);
    expect(onProgress).toHaveBeenCalledWith(1, 2);
    signal.abort();
    expect(raw.appFiles.downloadStop).toHaveBeenCalledWith({ transferId });
    answer(undefined);
    await forwarding;
    expect(progress.off).toHaveBeenCalledTimes(1);
  });

  it('reveals a file, lists the Apps to open in and opens in one, shows a selection', async () => {
    const { gugu, raw, menu } = build({ appFiles: pageFiles() });
    await gugu.files.reveal(ENTRY);
    await expect(gugu.files.openInApps()).resolves.toEqual([{ id: 'code', label: 'Code' }]);
    await gugu.files.openIn(ENTRY, 'code');
    expect(raw.appFiles.reveal).toHaveBeenCalledWith({ ref: REF });
    expect(raw.appFiles.openInApps).toHaveBeenCalledWith({});
    expect(raw.appFiles.openIn).toHaveBeenCalledWith({ ref: REF, app: 'code' });
    const selection = { file: ENTRY, rect: { x: 0, y: 0, width: 1, height: 1 } };
    gugu.files.showSelection(selection);
    expect(menu.show).toHaveBeenCalledWith(selection);
  });
});

describe('gugu.showContextMenu', () => {
  it('holds the selection menu while the file menu is open, and codes the host’s refusal', async () => {
    const { gugu, raw, menu } = build({ host: { showContextMenu: vi.fn(async (_menu: unknown) => 'picked') } });
    await expect(gugu.showContextMenu({ items: [] })).resolves.toBe('picked');
    expect(raw.showContextMenu).toHaveBeenCalledWith({ items: [] });
    expect(menu.hold.mock.invocationCallOrder[0]).toBeLessThan(raw.showContextMenu.mock.invocationCallOrder[0]);
    expect(menu.release).toHaveBeenCalledTimes(1);
    raw.showContextMenu.mockImplementationOnce(bridgeRefusal('busy', 'a menu is open'));
    expect(await refused(gugu.showContextMenu({ items: [] }))).toEqual({ code: 'busy', message: 'a menu is open' });
    expect(menu.release).toHaveBeenCalledTimes(2);
  });
});

describe('gugu.navigation', () => {
  it('is there only with the host’s navigationGo, and steps one back or forward', async () => {
    expect(build().gugu).not.toHaveProperty('navigation');
    const { gugu, raw } = build({ host: { navigationGo: vi.fn(async (_args: unknown) => true) } });
    expect(Object.keys(gugu.navigation)).toEqual(['go']);
    expect(Object.isFrozen(gugu.navigation)).toBe(true);
    await expect(gugu.navigation.go(-1)).resolves.toBe(true);
    expect(raw.navigationGo).toHaveBeenCalledWith({ delta: -1 });
    expect(await refused(gugu.navigation.go(2))).toEqual({ code: 'invalid', message: 'Navigation delta must be -1 or 1' });
    raw.navigationGo.mockImplementationOnce(bridgeRefusal('denied', 'no history'));
    expect(await refused(gugu.navigation.go(1))).toEqual({ code: 'denied', message: 'no history' });
  });

  it('holds the host’s Back as the page’s own step until released; a claim refused lets go', async () => {
    let back!: () => void;
    const off = vi.fn<Dispose>();
    const { gugu, raw } = build({
      host: {
        navigationGo: vi.fn<Spy>(), navigationClaimBack: vi.fn(async (_claimed: boolean) => true),
        onBack: vi.fn((hear: () => void) => { back = hear; return off; }),
      },
    });
    expect(await refused(gugu.navigation.onBack('not a function'))).toMatchObject({ code: 'invalid' });
    const handler = vi.fn<Spy>();
    const release = await gugu.navigation.onBack(handler);
    expect(raw.navigationClaimBack).toHaveBeenCalledWith(true);
    back();
    expect(handler).toHaveBeenCalledTimes(1);
    await release();
    expect(off).toHaveBeenCalledTimes(1);
    expect(raw.navigationClaimBack).toHaveBeenLastCalledWith(false);
    raw.navigationClaimBack.mockImplementationOnce(bridgeRefusal('unsupported', 'no Back here'));
    expect(await refused(gugu.navigation.onBack(handler))).toEqual({ code: 'unsupported', message: 'no Back here' });
    expect(off).toHaveBeenCalledTimes(2);
  });
});

describe('gugu.pages, surfaces, projection and modal', () => {
  it('on a page: mounts task pages and projections, posts from a surface, opens its modal from the raw host', () => {
    const { gugu, raw, host } = build({
      host: {
        pages: {}, onTaskPage: vi.fn<Spy>(), surfaces: {}, onSurface: vi.fn<Spy>(), projection: {}, onProjection: vi.fn<Spy>(),
        modal: {}, onModalFocus: vi.fn<Spy>(),
      },
    });
    expect(parts.taskPagesApi).not.toHaveBeenCalled();
    expect(Object.keys(gugu.pages)).toEqual(['mount']);
    expect(Object.isFrozen(gugu.pages)).toBe(true);
    expect(gugu.pages.mount('element', 'page-1', { error: 'e' })).toBe('task page mounted');
    expect(parts.mountTaskPage.mock.calls[0]![0]).toBe(host);
    expect(parts.mountTaskPage).toHaveBeenCalledWith(host, 'element', 'page-1', { error: 'e' });
    expect(gugu.surfaces).toBe(mockValue(parts.appSurfacesApi.mock.results[0]!));
    expect(parts.appSurfacesApi.mock.calls[0]).toEqual([host, false]);
    expect(parts.appSurfacesApi.mock.calls[0]![0]).toBe(host);
    expect(parts.projectionSources).not.toHaveBeenCalled();
    expect(Object.keys(gugu.projection)).toEqual(['mount']);
    expect(Object.isFrozen(gugu.projection)).toBe(false);
    expect(gugu.projection.mount('element', 'projection-1', { fit: true })).toBe('projection mounted');
    expect(parts.mountProjection).toHaveBeenCalledWith(host, 'element', 'projection-1', { fit: true });
    expect(parts.createModalApi.mock.calls[0]![0]).toBe(raw);
    expect(gugu.modal).toBe(mockValue(parts.createModalApi.mock.results[0]!));
    expect(parts.appSurfacesApi.mock.invocationCallOrder[0]).toBeLessThan(parts.createModalApi.mock.invocationCallOrder[0]!);
  });

  it('on a program: task pages and projection sources, built in order on the host', () => {
    const { gugu, host } = build({
      host: { program: true, pages: {}, onTaskPage: vi.fn<Spy>(), surfaces: {}, onSurface: vi.fn<Spy>(), projection: {}, onProjectionSource: vi.fn<Spy>() },
    });
    expect(gugu.pages).toBe(mockValue(parts.taskPagesApi.mock.results[0]!));
    expect(parts.taskPagesApi.mock.calls[0]![0]).toBe(host);
    expect(parts.appSurfacesApi.mock.calls[0]).toEqual([host, true]);
    expect(gugu.projection).toBe(mockValue(parts.projectionSources.mock.results[0]!));
    expect(parts.projectionSources.mock.calls[0]![0]).toBe(host);
    const order = [parts.taskPagesApi, parts.appSurfacesApi, parts.projectionSources].map((spy) => spy.mock.invocationCallOrder[0]!);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(gugu).not.toHaveProperty('modal');
  });

  it('falls back to a page’s mount without the program’s events, and has no projection without its events', () => {
    const { gugu } = build({ host: { program: true, pages: {}, projection: {} } });
    expect(parts.taskPagesApi).not.toHaveBeenCalled();
    expect(Object.keys(gugu.pages)).toEqual(['mount']);
    expect(gugu).not.toHaveProperty('projection');
  });
});

describe('gugu.dispatch', () => {
  it('is there with the host’s dispatch, passing a call without images as it is', async () => {
    expect(build().gugu).not.toHaveProperty('dispatch');
    const { gugu, raw } = build({ host: { dispatch: vi.fn(async (..._args: unknown[]) => 'sent') } });
    const options = { to: { chat: CHAT } };
    await expect(gugu.dispatch('hello', options)).resolves.toBe('sent');
    expect(raw.dispatch.mock.calls[0]![1]).toBe(options);
    raw.dispatch.mockImplementationOnce(bridgeRefusal('denied', 'not in that chat'));
    expect(await refused(gugu.dispatch('hello'))).toEqual({ code: 'denied', message: 'not in that chat' });
  });

  it('carries images as bytes; what is not a list of Blobs is invalid', async () => {
    type DispatchOptions = { images: { name: string; type: string; bytes: ArrayBuffer }[]; draft: boolean };
    const { gugu, raw } = build({ host: { dispatch: vi.fn(async (..._args: [text: unknown, options: DispatchOptions]) => 'sent') } });
    await gugu.dispatch('look', { draft: true, images: [new File(['png'], 'a.png', { type: 'image/png' }), new Blob(['x'])] });
    const [text, options] = raw.dispatch.mock.calls[0]!;
    expect(text).toBe('look');
    expect(options).toMatchObject({ draft: true, images: [{ name: 'a.png', type: 'image/png' }, { name: '', type: '' }] });
    expect(new TextDecoder().decode(options.images[0].bytes)).toBe('png');
    expect(await refused(gugu.dispatch('look', { images: 'a.png' }))).toMatchObject({ code: 'invalid' });
    expect(await refused(gugu.dispatch('look', { images: ['a.png'] }))).toMatchObject({ code: 'invalid' });
    expect(raw.dispatch).toHaveBeenCalledTimes(1);
  });
});

describe('gugu.bind and gugu.codemirror', () => {
  it('loads the editor once, then binds a view with this page’s upload and coded reportError', async () => {
    type EditorPage = { upload: Files['upload']; reportError: CodedHost['reportError'] };
    const editor = {
      codemirror: { EditorView: 'view' },
      bindCodemirror: vi.fn((..._args: [view: unknown, file: unknown, page: EditorPage]) => 'editor binding'),
    };
    const codemirror = vi.fn(async () => editor);
    const { gugu, raw, host } = build({ load: { codemirror } });
    expect(Object.keys(gugu.bind)).toEqual(['codemirror', 'text']);
    expect(Object.isFrozen(gugu.bind)).toBe(true);
    expect(thrown(() => gugu.bind.codemirror('view', ENTRY))).toMatchObject({ code: 'invalid' });
    const loading = gugu.codemirror();
    expect(gugu.codemirror()).toBe(loading);
    await expect(loading).resolves.toBe(editor.codemirror);
    expect(codemirror).toHaveBeenCalledTimes(1);
    expect(gugu.bind.codemirror('view', ENTRY)).toBe('editor binding');
    const [view, file, page] = editor.bindCodemirror.mock.calls[0]!;
    expect([view, file]).toEqual(['view', ENTRY]);
    expect(page.upload).toBe(gugu.files.upload);
    expect(page.reportError).toBe(host.reportError);
    expect(page.reportError).not.toBe(raw.reportError);
  });

  it('binds text only once a files verb loaded the files module', async () => {
    const { gugu, module } = build({ load: { codemirror: vi.fn<Spy>() } });
    expect(thrown(() => gugu.bind.text('textarea', ENTRY))).toMatchObject({ code: 'invalid' });
    await gugu.files.list({ chat: CHAT });
    expect(gugu.bind.text('textarea', ENTRY)).toBe('text binding');
    expect(module.bindText).toHaveBeenCalledWith('textarea', ENTRY);
  });
});

describe('the host’s readers: clipboard, messages, chats, prompts, credentials, sessions', () => {
  it('passes each through coded, frozen, with only the members the host has', async () => {
    const members = [
      ['clipboard', ['writeText']], ['messages', ['history', 'search']], ['chats', ['list', 'members']],
      ['prompts', ['list', 'save', 'delete']], ['credentials', ['read', 'write']], ['sessions', ['index', 'read']],
    ] satisfies [ReaderArea, string[]][];
    type ReaderMocks = Record<string, Mock<(...args: unknown[]) => Promise<string>>>;
    const { gugu, raw } = build({
      host: Object.fromEntries<ReaderMocks>(members.map(([area, names]) =>
        [area, Object.fromEntries<ReaderMocks[string]>(names.map((name) => [name, vi.fn(async (..._args: unknown[]) => `${area}.${name}`)]))])),
    });
    for (const [area, names] of members) {
      expect(Object.keys(gugu[area])).toEqual(names);
      expect(Object.isFrozen(gugu[area])).toBe(true);
      for (const name of names) {
        expect(gugu[area][name]).not.toBe(raw[area][name]);
        await expect(gugu[area][name]('arg')).resolves.toBe(`${area}.${name}`);
        expect(raw[area][name]).toHaveBeenCalledWith('arg');
      }
    }
    raw.messages.search.mockImplementationOnce(bridgeRefusal('denied', 'chat:read'));
    expect(await refused(gugu.messages.search({}))).toEqual({ code: 'denied', message: 'chat:read' });
  });

  it('has the credential picker where the host has one', async () => {
    const choose = vi.fn(async () => ({ chosen: true }));
    const { gugu } = build({ host: { credentials: { read: vi.fn<Spy>(), write: vi.fn<Spy>(), choose } } });
    expect(Object.keys(gugu.credentials)).toEqual(['read', 'write', 'choose']);
    await expect(gugu.credentials.choose('example.test')).resolves.toEqual({ chosen: true });
  });
});

describe('gugu.bindings', () => {
  it('passes get, list and read through coded, each where the host has it', async () => {
    const { gugu, raw } = build({
      host: { bindings: { get: vi.fn(async () => 'bound'), list: vi.fn<Spy>(), read: vi.fn<Spy>() } },
    });
    expect(Object.keys(gugu.bindings)).toEqual(['get', 'list', 'read']);
    expect(Object.isFrozen(gugu.bindings)).toBe(true);
    await expect(gugu.bindings.get('helper')).resolves.toBe('bound');
    raw.bindings.get.mockImplementationOnce(bridgeRefusal('not-found', 'no such binding'));
    expect(await refused(gugu.bindings.get('other'))).toEqual({ code: 'not-found', message: 'no such binding' });

    const partial = build({ host: { bindings: { get: vi.fn<Spy>() } } });
    expect(Object.keys(partial.gugu.bindings)).toEqual(['get']);
  });

  it('watches a binding’s schedules once per name, reports a refused watch on the raw host, and lets go', async () => {
    let tell!: (binding: string) => void;
    const watchSchedules = vi.fn(async (_name: string, _on: boolean) => undefined);
    const { gugu, raw } = build({
      host: {
        bindings: { get: vi.fn<Spy>(), schedules: vi.fn(async () => []), controlSchedule: vi.fn(async () => 'ok'), watchSchedules },
        onSchedulesChanged: vi.fn((hear: (binding: string) => void) => { tell = hear; return () => undefined; }),
      },
    });
    expect(Object.keys(gugu.bindings)).toEqual(['get', 'schedules', 'controlSchedule', 'onSchedulesChanged']);
    await expect(gugu.bindings.schedules('helper')).resolves.toEqual([]);
    await expect(gugu.bindings.controlSchedule('helper', { pause: true })).resolves.toBe('ok');
    expect(thrown(() => gugu.bindings.onSchedulesChanged('', vi.fn<Spy>()))).toMatchObject({ code: 'invalid' });
    expect(thrown(() => gugu.bindings.onSchedulesChanged('helper', 'no'))).toMatchObject({ code: 'invalid' });
    const first = vi.fn<Spy>(), second = vi.fn<Spy>();
    const offFirst = gugu.bindings.onSchedulesChanged('helper', first);
    const offSecond = gugu.bindings.onSchedulesChanged('helper', second);
    expect(raw.onSchedulesChanged).toHaveBeenCalledTimes(1);
    expect(watchSchedules.mock.calls).toEqual([['helper', true]]);
    tell('helper');
    tell('someone else');
    expect(first.mock.calls).toEqual([[{ name: 'helper' }]]);
    expect(second.mock.calls).toEqual([[{ name: 'helper' }]]);
    offFirst();
    expect(watchSchedules).toHaveBeenCalledTimes(1);
    offSecond();
    offSecond();
    expect(watchSchedules.mock.calls).toEqual([['helper', true], ['helper', false]]);

    watchSchedules.mockImplementationOnce(() => Promise.reject(new Error('not bound')));
    gugu.bindings.onSchedulesChanged('stranger', vi.fn<Spy>());
    await settle();
    expect(raw.reportError).toHaveBeenCalledWith('gugu.bindings.onSchedulesChanged(stranger): not bound');

    const unheard = build({ host: { bindings: { get: vi.fn<Spy>(), watchSchedules } } });
    expect(unheard.gugu.bindings).not.toHaveProperty('onSchedulesChanged');
  });
});

describe('gugu.cloud', () => {
  it('reads coded, writes with write or a program’s programWrite, and has on only with subscriptions', async () => {
    const { gugu, raw } = build({ host: { cloud: { read: vi.fn(async () => 'value'), programWrite: vi.fn(async () => 'written') } } });
    expect(Object.keys(gugu.cloud)).toEqual(['read', 'write']);
    expect(Object.isFrozen(gugu.cloud)).toBe(true);
    await expect(gugu.cloud.read('board', { key: 1 })).resolves.toBe('value');
    await expect(gugu.cloud.write('board', { key: 2 })).resolves.toBe('written');
    expect(raw.cloud.programWrite).toHaveBeenCalledWith('board', { key: 2 });
    raw.cloud.read.mockImplementationOnce(bridgeRefusal('denied', 'cloud'));
    expect(await refused(gugu.cloud.read('board'))).toEqual({ code: 'denied', message: 'cloud' });
    expect(Object.keys(build({ host: { cloud: { read: vi.fn<Spy>() } } }).gugu.cloud)).toEqual(['read']);
  });

  it('subscribes once per topic and event however many handlers, and reports a refusal as the App’s error', async () => {
    let tell!: (topic: string, event: string, heard: unknown) => void;
    const cloud = {
      read: vi.fn<Spy>(), write: vi.fn<Spy>(),
      subscribe: vi.fn(async (_topic: string, _event: string) => undefined),
      unsubscribe: vi.fn(async (_topic: string, _event: string) => undefined),
    };
    const { gugu, raw } = build({
      host: { cloud, onCloudHeard: vi.fn((hear: typeof tell) => { tell = hear; return () => undefined; }) },
    });
    expect(Object.keys(gugu.cloud)).toEqual(['read', 'write', 'on']);
    expect(thrown(() => gugu.cloud.on('', 'changed', vi.fn<Spy>()))).toMatchObject({ code: 'invalid' });
    expect(thrown(() => gugu.cloud.on('board', 'changed', 'no'))).toMatchObject({ code: 'invalid' });
    const first = vi.fn<Spy>(), second = vi.fn<Spy>();
    const offFirst = gugu.cloud.on('board', 'changed', first);
    const offSecond = gugu.cloud.on('board', 'changed', second);
    expect(raw.onCloudHeard).toHaveBeenCalledTimes(1);
    expect(cloud.subscribe.mock.calls).toEqual([['board', 'changed']]);
    tell('board', 'changed', { payload: { n: 1 } });
    tell('board', 'moved', { payload: { n: 2 } });
    expect(first.mock.calls).toEqual([[{ payload: { n: 1 } }]]);
    expect(second.mock.calls).toEqual([[{ payload: { n: 1 } }]]);
    offFirst();
    expect(cloud.unsubscribe).not.toHaveBeenCalled();
    offSecond();
    offSecond();
    expect(cloud.unsubscribe.mock.calls).toEqual([['board', 'changed']]);

    cloud.subscribe.mockImplementationOnce(() => Promise.reject(new Error('not allowed')));
    gugu.cloud.on('secret', 'changed', vi.fn<Spy>());
    await settle();
    expect(raw.reportError).toHaveBeenCalledWith('gugu.cloud.on(secret): not allowed');
  });
});

describe('gugu.account', () => {
  it('watches a key once however many handlers, and gives a later one the value already heard', async () => {
    let tell!: (key: string, value: unknown) => void;
    const account = { get: vi.fn(async () => 'kept'), set: vi.fn(async () => undefined), watch: vi.fn(async (_key: string, _on: boolean) => undefined) };
    const { gugu, raw } = build({ host: { account, onAccountValue: vi.fn((hear: typeof tell) => { tell = hear; return () => undefined; }) } });
    const api = (gugu as unknown as { account: { get(key: string): Promise<unknown>; watch(key: unknown, fn: unknown): () => void } }).account;
    await expect(api.get('front')).resolves.toBe('kept');
    expect(thrown(() => api.watch('', vi.fn<Spy>()))).toMatchObject({ code: 'invalid' });
    const first = vi.fn<Spy>(), second = vi.fn<Spy>();
    const offFirst = api.watch('front', first);
    tell('front', 'desk');
    tell('other', 'lab');
    const offSecond = api.watch('front', second);
    await settle();
    expect(account.watch.mock.calls).toEqual([['front', true]]);
    expect(first.mock.calls).toEqual([['desk']]);
    expect(second.mock.calls).toEqual([['desk']]);
    offFirst();
    expect(account.watch).toHaveBeenCalledTimes(1);
    offSecond();
    expect(account.watch.mock.calls.at(-1)).toEqual(['front', false]);

    account.watch.mockImplementationOnce(() => Promise.reject(new Error('not signed in')));
    api.watch('front', vi.fn<Spy>());
    await settle();
    expect(raw.reportError).toHaveBeenCalledWith('gugu.account.watch(front): not signed in');
  });

  it('is absent where the host has none', () => {
    expect('account' in (build({}).gugu as object)).toBe(false);
  });
});

describe('gugu.markdown', () => {
  it('loads the renderer once, for this very gugu', async () => {
    expect(build().gugu).not.toHaveProperty('markdown');
    const markdownFor = vi.fn((_gugu: unknown) => 'renderer');
    const markdown = vi.fn(async () => ({ markdownFor }));
    const { gugu } = build({ load: { markdown } });
    const loading = gugu.markdown();
    expect(gugu.markdown()).toBe(loading);
    await expect(loading).resolves.toBe('renderer');
    expect(markdown).toHaveBeenCalledTimes(1);
    expect(markdownFor.mock.calls[0]![0]).toBe(gugu);
  });
});
