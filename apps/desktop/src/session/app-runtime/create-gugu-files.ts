import type { TabOpenIntent } from '@shared/view-state';
import { folderOf, placeKey, placeOf, type AppPlace } from '@shared/extensions/app-runtime-protocol';
import type { ExtensionFileChangeBatch } from '@shared/extensions/bridge-protocol';
import { uploadInParts } from '@shared/extensions/working-copy-upload';
import { guguError, refOf, type GuguHost } from './host';
import { countsOf } from './check-counts';
import type { selectionMenuApi } from './selection-menu';

type FilesModule = typeof import('./files-entry');

type RawHost = GuguHost & Record<string, unknown>;
type SelectionMenu = ReturnType<typeof selectionMenuApi>;
type HostFileVerbs = GuguHost['appFiles'];
type DownloadProgressListener = (hear: (id: string, done: number, total: number) => void) => () => void;
type FileTransferOptions = {
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
};
type FileUploadOptions = {
  sourceMessageIds?: string[];
  keep?: string;
  replace?: boolean;
  onProgress?: (sent: number, total: number) => void;
  signal?: AbortSignal;
};
type OpenWithOptions = {
  ask?: boolean;
  at?: Record<string, string>;
  peek?: boolean;
  tab?: string;
  intent?: TabOpenIntent;
  viewState?: Record<string, unknown>;
  among?: unknown[];
  origin?: { x: number; y: number; width: number; height: number };
};

/**
 * `gugu.files` (create-gugu.ts), built on the host `createGugu` made: the verbs that load the files module with
 * `loadFiles`, the ones that go straight to the host, and the page's gesture halves where the host has them.
 */
export function filesApi(
  host: GuguHost,
  raw: RawHost,
  loadFiles: () => Promise<FilesModule>,
  selectionMenu: SelectionMenu,
) {
  const onChanged = createFileWatcher(host);

  // The gesture halves, where the host has them: a page's (`VerbFacts.only`), never a background page's or a program's.
  const { upload, download, openWith, forward } = host.appFiles;
  // Every call names where its file is (真源原则 13): an entry or `ctx.file` carries it, a place says it.
  const files = Object.freeze({
    /** A page's selection in a file it opened, or null when it goes: the host's selection menu, drawn here (selection-menu.ts). */
    ...(host.appFiles.selectionAction ? { showSelection: (selection: unknown) => selectionMenu.show(selection) } : {}),
    open: (file: unknown, options?: { readOnly?: boolean }) => openFileForApp(host, loadFiles, selectionMenu, file, options),
    list: (place: unknown) => loadFiles().then((m) => m.listEntries(host, place)),
    /** Across every chat the reader is in, needing `files:read`: by a piece of the path, newest first; what this person opened last. */
    search: (options?: unknown) => loadFiles().then((m) => m.searchEntries(host, options)),
    recent: (options?: unknown) => loadFiles().then((m) => m.recentEntries(host, options)),
    create: (target: unknown, content: string | object, options?: { sourceMessageIds?: string[]; ifExists?: 'use' }) =>
      loadFiles().then((m) => m.createFile(host, target, content, options)),
    remove: (file: unknown) => loadFiles().then((m) => m.removeFile(host, file)),
    rename: (file: unknown, name: string) => loadFiles().then((m) => m.renameFile(host, file, name)),
    /** 「设为临时 / 一直保留」: `'temporary'` clears its cloud copy after the uploader's period, from now; `'permanent'` keeps it. */
    keep: (files: unknown, how: 'temporary' | 'permanent') => withRefs(files, (refs) => host.appFiles.keep({ refs, how })),
    /** 子文件夹: a chat's folder at `path` (made all the way down), and a file or folder moved into another (`''` the top). */
    mkdir: (target: unknown) => loadFiles().then((m) => m.makeFolder(host, target)),
    move: (file: unknown, to: unknown) => loadFiles().then((m) => m.moveFile(host, file, to)),
    onChanged,
    viewPreferences: (place: unknown, options?: { showAppData?: boolean }) => withPlace(place, (where) => host.appFiles.viewPreferences({ place: where, ...options })),
    replace: (file: unknown, content: unknown, options?: { expectedUpdatedAt?: string; expectedVersion?: number }) =>
      replaceFileForApp(host, file, content, options),
    /** A working copy's text whole, where the page holds it and no live document does; and whether it is there. */
    readText: (file: unknown, options?: { maxBytes?: number; onProgress?: (done: number, total: number) => void }) =>
      readFileTextForApp(host, raw, file, options),
    exists: (file: unknown) => withRef(file, (ref) => host.appFiles.exists({ ref })),
    /** A file's unsaved edits, kept on its machine for after a crash: read (no `text`), kept, dropped (`null`). */
    draft: (file: unknown, text?: string | null) => withRef(file, (ref) => host.appFiles.draft({ ref, ...(text === undefined ? {} : { text }) })),
    /** Saves over the version `readText` read: `content-changed` when the disk moved on since. */
    writeText: (file: unknown, text: string) => withRef(file, (ref) => host.appFiles.writeText({ ref, text })),
    /** Whether whoever reads may delete each file (an entry, or a list of them), in order — ask as its menu opens. */
    canDelete: (files: unknown) => withRefs(files, (refs) => host.appFiles.canDelete({ refs })),
    /** G2 A chat file's kept versions, newest first; one's content: a text file's as text, a stored file's as a Blob. */
    versions: (file: unknown) => withRef(file, (ref) => host.appFiles.versions({ ref })),
    readVersion: (file: unknown, n: number) =>
      withRef(file, async (ref) => {
        const version = await host.appFiles.readVersion({ ref, n });
        return 'text' in version ? version.text : new Blob([version.bytes], { type: version.contentType });
      }),
    // Straight to the host, not through the lazily loaded module: the picker and the save dialog
    // are allowed only inside the person's gesture, checked on this very call. Bytes the caller has need none (G5).
    // A4 `{ sourceMessageIds }`: the messages the files came from, as an entry gives them back.
    // 子文件夹 `{ chat, folder }`: the folder they go in (its path or id, made all the way down); not given, the top.
    // `{ keep }` 临时 / 保留: how long a stored copy stays ('temporary' | 'permanent'); not given, the chat's rule.
    // Into a working copy, `{ replace, onProgress, signal }`: bytes go in parts, a file of any size; one already there is
    // `name-taken` until `replace` says so; progress is the bytes sent of them all; `signal` stops it, nothing arrives.
    upload: (place: unknown, file?: unknown, options?: FileUploadOptions) =>
      uploadFilesForApp(host, upload, place, file, options),
    ...(download && openWith
      ? {
          // API 20: several files at once — one 「save to」 for them all (a folder on the desktop, the share sheet on the phone).
          // A working copy's folder (`entry.type: 'folder'`): saved whole. `{ onProgress, signal }`, one file or folder of a
          // working copy: the bytes saved of them all, and stopping it: nothing is left where it was going.
          download: (files: unknown, options?: FileTransferOptions) =>
            downloadFilesForApp(host, raw, download, files, options),
          // `{ ask: true }`: 「用别的 App 打开」 — every App that opens it, the person picks. `{ at }`: the place in it (a pill's).
          // `{ peek: true }`: beside this page, which stays as it is (G1). `{ among, origin }` (57): an image opens in the
          // host's viewer, paging through `among` and opening from `origin`.
          openWith: (file: unknown, options?: OpenWithOptions) => openFileWith(openWith, file, options),
        }
      : {}),
    // API 23: 「转发」 — one file or several, the host's forward page; resolves once it is up (what is sent is the person's).
    // `{ onProgress, signal }`: a working copy's file is read first, and that can be followed and stopped as a download can.
    ...(forward ? { forward: (files: unknown, options?: FileTransferOptions) =>
      forwardFilesForApp(host, raw, forward, files, options) } : {}),
    ...(host.appFiles.reveal ? { reveal: (file: unknown) => withRef(file, (ref) => host.appFiles.reveal!({ ref })) } : {}),
    ...(host.appFiles.openIn ? { openInApps: () => host.appFiles.openInApps!({}), openIn: (file: unknown, app: string) => withRef(file, (ref) => host.appFiles.openIn!({ ref, app })) } : {}),
  });
  return files;
}

function createFileWatcher(host: GuguHost) {
  /**
   * Each `files.onChanged(place, fn)` keeps its own host watch and caller, even at the same place. A watch the host
   * refuses (no `files:read`, a session not here) is reported as the
   * App's error — the call itself cannot reject, it returns the unsubscribe.
   */
  const watchers = new Map<string, (change: ExtensionFileChangeBatch) => void>();
  let nextWatch = 0;
  let hearing: (() => void) | null = null;
  const watch = (watchId: string, place: AppPlace & { folder?: string; id?: string }, on: boolean) =>
    host.appFiles.watch({ watchId, place, on }).catch((error: unknown) => {
      if (on) void host.reportError(`gugu.files.onChanged(${placeKey(place)}): ${error instanceof Error ? error.message : String(error)}`).catch(() => undefined);
    });
  function onChanged(place: unknown, handler: (change: ExtensionFileChangeBatch) => void): () => void {
    // A working copy may name a folder (`'.spec'`): what changes anywhere below it. Or one file (`id`, an entry or `ctx.file`).
    const { folder, id } = (place ?? {}) as { folder?: unknown; id?: unknown };
    const where = { ...placeOf(place), ...(typeof folder === 'string' && folder ? { folder } : {}), ...('workspace' in (place as object) && typeof id === 'string' && id ? { id } : {}) };
    const watchId = String(++nextWatch);
    if (typeof handler !== 'function') throw guguError('invalid', 'files.onChanged(place, fn) takes a function');
    hearing ??= host.onFilesChanged((id, change) => watchers.get(id)?.(change));
    watchers.set(watchId, handler);
    const registered = watch(watchId, where, true);
    return () => {
      if (watchers.delete(watchId)) void registered.then(() => watch(watchId, where, false));
    };
  }
  return onChanged;
}

function openFileForApp(
  host: GuguHost, loadFiles: () => Promise<FilesModule>, selectionMenu: SelectionMenu,
  file: unknown, options?: { readOnly?: boolean },
) {
  const counts = countsOf(host);
  counts?.opened();
  return withRef(file, (ref) => {
    const entry = (file as { entry?: { version?: unknown; type?: unknown }; version?: unknown; type?: unknown } | null)?.entry ?? file as { version?: unknown; type?: unknown } | null;
    // A version names a snapshot (gugu-dev#1865). A stored file's entry names the snapshot it is, which is its content
    // (its local copy answers it); a live text file (`text`/`json`) is opened as it is now, so its entry names none.
    const snapshot = typeof entry?.version === 'number' && entry.type !== 'text' && entry.type !== 'json' ? entry.version : undefined;
    const requested = host.appFiles.open({
      ref,
      ...(!host.program ? { deferDetails: true } : {}),
      ...(snapshot !== undefined ? { expectedVersion: snapshot } : {}),
      ...(options?.readOnly === true ? { readOnly: true } : {}),
    });
    void requested.then((opened) => selectionMenu.remember(opened.entry, opened.selectionMenu), () => undefined);
    const opening = loadFiles().then((m) => m.openFile(host, requested));
    // Observe a fast refusal even while the runtime is still loading.
    return Promise.all([opening, requested]).then(([opened]) => opened);
  }).finally(() => counts?.openSettled());
}

/**
 * `files.replace(file, blob, { expectedVersion })` (G1): a stored file's next version; nothing to pick, so no gesture.
 * A chat's file needs `expectedVersion` (the entry's `version` as read): `content-changed` if it was replaced since,
 * `invalid` without it. A working copy's file has no versions and takes none.
 */
function replaceFileForApp(
  host: GuguHost, file: unknown, content: unknown, options?: { expectedUpdatedAt?: string; expectedVersion?: number },
) {
  return withRef(file, async (ref) => {
    if (!(content instanceof Blob)) throw guguError('invalid', 'gugu.files.replace(file, content) takes the new content: a Blob or File');
    const expectedVersion = options?.expectedVersion ?? null, expectedUpdatedAt = options?.expectedUpdatedAt ?? null;
    return host.appFiles.replace({ ref, file: { name: '', contentType: content.type, bytes: await content.arrayBuffer() }, expectedUpdatedAt, expectedVersion });
  });
}

function readFileTextForApp(
  host: GuguHost, raw: RawHost, file: unknown, options?: { maxBytes?: number; onProgress?: (done: number, total: number) => void },
) {
  return withRef(file, (ref) => {
    const read = { ref, ...(options?.maxBytes === undefined ? {} : { maxBytes: options.maxBytes }) };
    const hearing = options?.onProgress && (raw.onDownloadProgress as DownloadProgressListener | undefined);
    if (!hearing) return host.appFiles.readText(read);
    const transferId = crypto.randomUUID();
    const off = hearing((id, done, total) => { if (id === transferId) options!.onProgress!(done, total); });
    return host.appFiles.readText({ ...read, transferId }).finally(off);
  });
}

function uploadFilesForApp(
  host: GuguHost, upload: HostFileVerbs['upload'], place: unknown, file: unknown, options?: FileUploadOptions,
) {
  return withPlace(place, (where) => {
    // Checked as list and create check it (folderOf): what is not a folder's path, id or entry is `invalid`.
    let folder: string | undefined;
    try {
      folder = folderOf((place as { folder?: unknown } | null)?.folder);
    } catch (error) {
      return Promise.reject(guguError('invalid', error instanceof Error ? error.message : String(error)));
    }
    if (file !== undefined && 'workspace' in where) {
      const blobs = (Array.isArray(file) ? file : [file]) as (Blob & { name?: unknown })[];
      if (blobs.length === 0 || blobs.some((blob) => !(blob instanceof Blob) || typeof blob.name !== 'string' || !blob.name)) return Promise.reject(guguError('invalid', 'gugu.files.upload takes a File, or a Blob with a name'));
      return uploadInParts((part) => host.appFiles.writeChunk(part), where, blobs.map((blob) => ({ name: blob.name as string, blob })), folder, options);
    }
    const into = { ...(folder === undefined ? {} : { folder }), ...(options?.keep === undefined ? {} : { keep: options.keep }) };
    return file === undefined
      ? upload({ place: where, sourceMessageIds: options?.sourceMessageIds, ...into })
      : uploadsOf(file).then((uploads) => upload({ place: where, files: uploads, sourceMessageIds: options?.sourceMessageIds, ...into }));
  });
}

function downloadFilesForApp(
  host: GuguHost,
  raw: RawHost,
  download: NonNullable<HostFileVerbs['download']>,
  files: unknown,
  options?: FileTransferOptions,
) {
  return Array.isArray(files)
    ? withRefs(files, (refs) => download({ refs }))
    : withRef(files, (ref) => {
      const folder = (files as { type?: unknown } | null)?.type === 'folder' ? { folder: true } : {};
      if (!options?.onProgress && !options?.signal) return download({ ref, ...folder });
      const transferId = crypto.randomUUID();
      const off = (raw.onDownloadProgress as DownloadProgressListener | undefined)?.((id, done, total) => { if (id === transferId) options.onProgress?.(done, total); });
      const stop = () => void host.appFiles.downloadStop?.({ transferId });
      options.signal?.addEventListener('abort', stop);
      return download({ ref, ...folder, transferId }).finally(() => {
        off?.();
        options.signal?.removeEventListener('abort', stop);
      });
    });
}

function openFileWith(openWith: NonNullable<HostFileVerbs['openWith']>, file: unknown, options?: OpenWithOptions) {
  // A folder of the working copy, not a file: `{ workspace, folder }`, its list in this tab.
  return typeof (file as { folder?: unknown } | null)?.folder === 'string'
    ? openWith({ ref: file as never })
    : withRef(file, (ref) => openWith(openWithFileArgs(ref, file, options)));
}

function openWithFileArgs(ref: ReturnType<typeof refOf>, file: unknown, options: OpenWithOptions | undefined) {
  // The entry's own name beside the ref: the host titles the file's waiting tab with it.
  return {
    ref,
    ...(typeof (file as { name?: unknown } | null)?.name === 'string' && (file as { name: string }).name
      ? { fileName: (file as { name: string }).name }
      : {}),
    ...(options?.viewState ? { viewState: options.viewState } : {}),
    ...(options?.ask === true ? { ask: true } : {}),
    ...(options?.at ? { at: options.at } : {}),
    ...(options?.peek === true ? { peek: true } : {}),
    ...(Object.hasOwn(options ?? {}, 'tab') ? { tab: options?.tab } : {}),
    ...(Object.hasOwn(options ?? {}, 'intent') ? { intent: options?.intent } : {}),
    ...openingViewArgs(options),
  };
}

function forwardFilesForApp(
  host: GuguHost,
  raw: RawHost,
  forward: NonNullable<HostFileVerbs['forward']>,
  files: unknown,
  options?: FileTransferOptions,
) {
  return withRefs(files, (refs) => {
    if (!options?.onProgress && !options?.signal) return forward({ refs });
    const transferId = crypto.randomUUID();
    const off = (raw.onDownloadProgress as DownloadProgressListener | undefined)?.((id, done, total) => { if (id === transferId) options.onProgress?.(done, total); });
    const stop = () => void host.appFiles.downloadStop?.({ transferId });
    options.signal?.addEventListener('abort', stop);
    return forward({ refs, transferId } as never).finally(() => {
      off?.();
      options.signal?.removeEventListener('abort', stop);
    });
  });
}

/** `refOf` throws on what is not a file; a verb answers that as a rejection, like every other. */
/** One file or several (API 20: files.keep, files.download): each a ref, as withRef reads one; none is `invalid`. */
function withRefs<T>(files: unknown, run: (refs: ReturnType<typeof refOf>[]) => Promise<T>): Promise<T> {
  let refs: ReturnType<typeof refOf>[];
  try {
    refs = (Array.isArray(files) ? files : [files]).map((file: unknown) => refOf(file));
  } catch (error) {
    return Promise.reject(error);
  }
  if (refs.length === 0) return Promise.reject(Object.assign(new Error('Give one file or more'), { code: 'invalid' }));
  return run(refs);
}

/**
 * API 57 `{ among, origin }` as they cross to the host: the entries' places alone (the host keeps those of the clicked
 * file's place, `openingViewOf`), and the box's four numbers.
 */
function openingViewArgs(options: { among?: unknown[]; origin?: { x: number; y: number; width: number; height: number } } | undefined): { among?: { id: string; chat?: string; workspace?: string }[]; origin?: { x: number; y: number; width: number; height: number } } {
  const among = Array.isArray(options?.among) ? options.among.flatMap((entry) => {
    const file = (entry ?? {}) as { id?: unknown; chat?: unknown; workspace?: unknown };
    return typeof file.id === 'string' ? [{ id: file.id, ...(typeof file.chat === 'string' ? { chat: file.chat } : {}), ...(typeof file.workspace === 'string' ? { workspace: file.workspace } : {}) }] : [];
  }) : undefined;
  const box = options?.origin;
  const origin = box && typeof box === 'object' ? { x: Number(box.x), y: Number(box.y), width: Number(box.width), height: Number(box.height) } : undefined;
  return { ...(among?.length ? { among } : {}), ...(origin ? { origin } : {}) };
}

function withRef<T>(file: unknown, run: (ref: ReturnType<typeof refOf>) => Promise<T>): Promise<T> {
  let ref: ReturnType<typeof refOf>;
  try {
    ref = refOf(file);
  } catch (error) {
    return Promise.reject(error);
  }
  return run(ref);
}

/** `placeOf` throws on what is not a place; a verb answers that as a rejection, coded `invalid`. */
function withPlace<T>(place: unknown, run: (where: AppPlace) => Promise<T>): Promise<T> {
  let where: AppPlace;
  try {
    where = placeOf(place);
  } catch (error) {
    return Promise.reject(guguError('invalid', error instanceof Error ? error.message : String(error)));
  }
  return run(where);
}

/** What `files.upload(file)` was handed — a File, or a Blob with a `name`, or a list of them — as bytes. */
async function uploadsOf(file: unknown): Promise<{ name: string; contentType: string; bytes: ArrayBuffer }[]> {
  const blobs = Array.isArray(file) ? file : [file];
  if (blobs.length === 0) throw guguError('invalid', 'gugu.files.upload takes a File, or a Blob with a name');
  return Promise.all(
    blobs.map(async (blob: unknown) => {
      const name = blob instanceof Blob ? (blob as Blob & { name?: unknown }).name : undefined;
      if (!(blob instanceof Blob) || typeof name !== 'string' || !name.trim()) {
        throw guguError('invalid', 'gugu.files.upload takes a File, or a Blob with a name');
      }
      return { name, contentType: blob.type, bytes: await blob.arrayBuffer() };
    }),
  );
}
