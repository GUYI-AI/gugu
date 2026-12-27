import { draftStore, type DraftStore } from '@shared/core/editor/draft';
import type { TabOpenIntent } from '@shared/view-state';
import { folderOf, placeKey, placeOf, type AppPlace } from '@shared/extensions/app-runtime-protocol';
import type { ExtensionFileChangeBatch } from '@shared/extensions/bridge-protocol';
import { uploadInParts } from '@shared/extensions/working-copy-upload';
import { guguError, refOf, type GuguHost } from './host';
import type { selectionMenuApi } from './selection-menu';

type FilesModule = typeof import('./files-entry');

type FileTransferOptions = { onProgress?: (done: number, total: number) => void; signal?: AbortSignal };
type ListenForProgress = (hear: (id: string, done: number, total: number) => void) => () => void;

/** An App's file verbs, using the host it was given. */
export function filesApi(
  host: GuguHost,
  raw: GuguHost & Record<string, unknown>,
  loadFiles: () => Promise<FilesModule>,
  selectionMenu: ReturnType<typeof selectionMenuApi>,
) {
  /**
   * Each `files.onChanged(place, fn)` keeps its own host watch and caller, even at the same place. A watch the host
   * refuses (no `files:read`, a session not here) is reported as the
   * App's error — the call itself cannot reject, it returns the unsubscribe.
   */
  const watchers = new Map<string, (change: ExtensionFileChangeBatch) => void>();
  let nextWatch = 0;
  let hearing: (() => void) | null = null;
  const reportWatchError = (place: AppPlace, error: unknown) =>
    void host.reportError(`gugu.files.onChanged(${placeKey(place)}): ${error instanceof Error ? error.message : String(error)}`).catch(() => undefined);
  const watch = (watchId: string, place: AppPlace & { folder?: string; id?: string }, on: boolean) =>
    host.appFiles.watch({ watchId, place, on }).then(() => true, (error: unknown) => {
      if (on) reportWatchError(place, error);
      return false;
    });
  function onChanged(
    place: unknown, handler: (change: ExtensionFileChangeBatch) => void, { onReady }: { onReady?: () => void | Promise<void> } = {},
  ): () => void {
    // A working copy may name a folder (`'.spec'`): what changes anywhere below it. Or one file (`id`, an entry or `ctx.file`).
    const { folder, id } = (place ?? {}) as { folder?: unknown; id?: unknown };
    const where = { ...placeOf(place), ...(typeof folder === 'string' && folder ? { folder } : {}), ...('workspace' in (place as object) && typeof id === 'string' && id ? { id } : {}) };
    const watchId = String(++nextWatch);
    if (typeof handler !== 'function') throw guguError('invalid', 'files.onChanged(place, fn) takes a function');
    hearing ??= host.onFilesChanged((id, change) => watchers.get(id)?.(change));
    watchers.set(watchId, handler);
    const registered = watch(watchId, where, true);
    // The host has finished setting up this watch. This is not a change or a resync.
    if (onReady) void registered.then((ready) => {
      if (ready && watchers.has(watchId)) return onReady();
    }).catch((error: unknown) => reportWatchError(where, error));
    return () => {
      if (watchers.delete(watchId)) void registered.then(() => watch(watchId, where, false));
    };
  }

  // The gesture halves, where the host has them: a page's (`VerbFacts.hosts`), never a background page's or a program's.
  const { upload, download, openWith, forward } = host.appFiles;
  /**
   * `files.replace(file, blob, { expectedUpdatedAt })` (G1): a stored file's new content; nothing to pick, so no gesture.
   * A chat's file needs `expectedUpdatedAt` (the entry's `updatedAt` as read): `content-changed` if it changed since,
   * `invalid` without it; `read-only` for a read-only file. A working copy's file is written over and takes none.
   */
  const replace = (file: unknown, content: unknown, options?: { expectedUpdatedAt?: string }) =>
    withRef(file, async (ref) => {
      if (!(content instanceof Blob)) throw guguError('invalid', 'gugu.files.replace(file, content) takes the new content: a Blob or File');
      const expectedUpdatedAt = options?.expectedUpdatedAt ?? null;
      return host.appFiles.replace({ ref, file: { name: '', contentType: content.type, bytes: await content.arrayBuffer() }, expectedUpdatedAt });
    });
  /** One store a file, so what its draft was typed against is sent once (`draftStore`). */
  const drafts = new Map<string, DraftStore>();
  const draftOf = (ref: Parameters<typeof host.appFiles.draft>[0]['ref']) => {
    const key = JSON.stringify(ref);
    const store = drafts.get(key) ?? draftStore((what) => host.appFiles.draft({ ref, ...what }));
    drafts.set(key, store);
    return store;
  };
  // Every call names where its file is (真源原则 13): an entry or `ctx.file` carries it, a place says it.
  const withTransfer = <T>(options: FileTransferOptions | undefined, run: (transferId?: string) => Promise<T>) => {
    if (!options?.onProgress && !options?.signal) return run();
    const transferId = crypto.randomUUID();
    const off = (raw.onDownloadProgress as ListenForProgress | undefined)?.((id, done, total) => {
      if (id === transferId) options.onProgress?.(done, total);
    });
    const stop = () => void host.appFiles.downloadStop?.({ transferId });
    options.signal?.addEventListener('abort', stop);
    return run(transferId).finally(() => {
      off?.();
      options.signal?.removeEventListener('abort', stop);
    });
  };

  /** A working copy's text whole, where the page holds it and no live document does; whether it is there; a save over it. */
  const workingCopyText = (readText: NonNullable<GuguHost['appFiles']['readText']>, exists: NonNullable<GuguHost['appFiles']['exists']>,
    writeText: NonNullable<GuguHost['appFiles']['writeText']>) => ({
    readText: (file: unknown, options?: { maxBytes?: number; onProgress?: (done: number, total: number) => void }) => withRef(file, (ref) => {
      const read = { ref, ...(options?.maxBytes === undefined ? {} : { maxBytes: options.maxBytes }) };
      const hearing = options?.onProgress && (raw.onDownloadProgress as ListenForProgress | undefined);
      if (!hearing) return readText(read);
      const transferId = crypto.randomUUID();
      const off = hearing((id, done, total) => { if (id === transferId) options!.onProgress!(done, total); });
      return readText({ ...read, transferId }).finally(off);
    }),
    exists: (file: unknown) => withRef(file, (ref) => exists({ ref })),
    /** Saves over the version `readText` read: `content-changed` when the disk moved on since. */
    writeText: (file: unknown, text: string) => withRef(file, (ref) => writeText({ ref, text })),
  });
  return Object.freeze({
    /** A page's selection in a file it opened, or null when it goes: the host's selection menu, drawn here (selection-menu.ts). */
    ...(host.appFiles.selectionAction ? { showSelection: (selection: unknown) => selectionMenu.show(selection), showSelectionBar: (bar: unknown) => selectionMenu.showBar(bar) } : {}),
    open: (file: unknown, options?: { readOnly?: boolean }) => withRef(file, (ref) => {
      const requested = host.appFiles.open({ ref, ...(!host.program ? { deferDetails: true } : {}), ...(options?.readOnly === true ? { readOnly: true } : {}) });
      void requested.then((opened) => selectionMenu.remember(opened.entry, opened.selectionMenu), () => undefined);
      const opening = loadFiles().then((m) => m.openFile(host, requested));
      // Observe a fast refusal even while the runtime is still loading.
      return Promise.all([opening, requested]).then(([opened]) => opened);
    }),
    list: (place: unknown) => loadFiles().then((m) => m.listEntries(host, place)),
    /** Across every chat the reader is in, needing `files:read`: by a piece of the path, newest first; what this person opened last. */
    search: (options?: unknown) => loadFiles().then((m) => m.searchEntries(host, options)),
    recent: (options?: unknown) => loadFiles().then((m) => m.recentEntries(host, options)),
    create: (target: unknown, content: string | object, options?: { sourceMessageIds?: string[]; ifExists?: 'use'; readOnly?: boolean }) =>
      loadFiles().then((m) => m.createFile(host, target, content, options)),
    remove: (file: unknown) => loadFiles().then((m) => m.removeFile(host, file)),
    rename: (file: unknown, name: string) => loadFiles().then((m) => m.renameFile(host, file, name)),
    /** 「设为临时 / 一直保留」: `'temporary'` clears its cloud copy after the uploader's period, from now; `'permanent'` keeps it. */
    keep: (files: unknown, how: 'temporary' | 'permanent') => withRefs(files, (refs) => host.appFiles.keep({ refs, how })),
    /** 子文件夹: a chat's folder at `path` (made all the way down), and a file or folder moved into another (`''` the top). */
    mkdir: (target: unknown) => loadFiles().then((m) => m.makeFolder(host, target)),
    /** A chat folder's rules: their text, revision and whether the reader may change them; `setRules` replaces the whole text. */
    rules: (place: unknown) => withPlace(place, (where) => host.appFiles.rules({ place: where })),
    setRules: (place: unknown, rules: string, options?: { revision?: number }) =>
      withPlace(place, (where) => host.appFiles.setRules({ place: where, rules, ...(options?.revision === undefined ? {} : { revision: options.revision }) })),
    move: (file: unknown, to: unknown) => loadFiles().then((m) => m.moveFile(host, file, to)),
    onChanged,
    viewPreferences: (place: unknown, options?: { showAppData?: boolean }) => withPlace(place, (where) => host.appFiles.viewPreferences({ place: where, ...options })),
    replace,
    /** A writable copy of a chat file (a read-only one's way to change): beside it, or `{ name, folder }`; answers its entry. */
    copy: (file: unknown, options?: { name?: string; folder?: string }) =>
      withRef(file, (ref) => host.appFiles.copy({ ref, ...(options?.name === undefined ? {} : { name: options.name }), ...(options?.folder === undefined ? {} : { folder: options.folder }) })),
    /** A file's unsaved edits, kept on its machine for after a crash: read (no `text`), kept, dropped (`null`). */
    draft: (file: unknown, text?: string | null, options?: { base?: string }) =>
      withRef(file, (ref) => (typeof text === 'string' && options?.base !== undefined
        ? draftOf(ref).put(text, options.base).then(() => null)
        : host.appFiles.draft({ ref, ...(text === undefined ? {} : { text }) }) as Promise<string | null>)),
    /** The same edits with the file's text they were typed against. A machine older than this answers the text alone. */
    draftWithBase: (file: unknown) => withRef(file, (ref) => draftOf(ref).get()),
    // A working copy's text, where the host has one (`VerbFacts.hosts`): a phone holds none, so these are not on its `gugu`.
    ...(host.appFiles.readText && host.appFiles.exists && host.appFiles.writeText ? workingCopyText(host.appFiles.readText, host.appFiles.exists, host.appFiles.writeText) : {}),
    /** Whether whoever reads may delete each file (an entry, or a list of them), in order — ask as its menu opens. */
    canDelete: (files: unknown) => withRefs(files, (refs) => host.appFiles.canDelete({ refs })),
    // Straight to the host, not through the lazily loaded module: the picker and the save dialog
    // are allowed only inside the person's gesture, checked on this very call. Bytes the caller has need none (G5).
    // A4 `{ sourceMessageIds }`: the messages the files came from, as an entry gives them back.
    // 子文件夹 `{ chat, folder }`: the folder they go in (its path or id, made all the way down); not given, the top.
    // `{ keep }` 临时 / 保留: how long a stored copy stays ('temporary' | 'permanent'); not given, the chat's rule.
    // `{ readOnly: true }`: a chat's files made read-only, for good: no one changes them, `files.copy` makes a writable copy.
    // Into a working copy, `{ replace, onProgress, signal }`: bytes go in parts, a file of any size; one already there is
    // `name-taken` until `replace` says so; progress is the bytes sent of them all; `signal` stops it, nothing arrives.
    upload: (place: unknown, file?: unknown, options?: { sourceMessageIds?: string[]; keep?: string; readOnly?: boolean; replace?: boolean; onProgress?: (sent: number, total: number) => void; signal?: AbortSignal }) =>
      withPlace(place, (where) => {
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
        const into = { ...(folder === undefined ? {} : { folder }), ...(options?.keep === undefined ? {} : { keep: options.keep }), ...(options?.readOnly === undefined ? {} : { readOnly: options.readOnly }) };
        return file === undefined
          ? upload({ place: where, sourceMessageIds: options?.sourceMessageIds, ...into })
          : uploadsOf(file).then((uploads) => upload({ place: where, files: uploads, sourceMessageIds: options?.sourceMessageIds, ...into }));
      }),
    ...(download && openWith
      ? {
          // API 20: several files at once — one 「save to」 for them all (a folder on the desktop, the share sheet on the phone).
          // A working copy's folder (`entry.type: 'folder'`): saved whole. `{ onProgress, signal }`, one file or folder of a
          // working copy: the bytes saved of them all, and stopping it: nothing is left where it was going.
          download: (files: unknown, options?: FileTransferOptions) => (Array.isArray(files)
            ? withRefs(files, (refs) => download({ refs }))
            : withRef(files, (ref) => {
              const folder = (files as { type?: unknown } | null)?.type === 'folder' ? { folder: true } : {};
              return withTransfer(options, (transferId) => download({ ref, ...folder, ...(transferId === undefined ? {} : { transferId }) }));
            })),
          // `{ ask: true }`: 「用别的 App 打开」 — every App that opens it, the person picks. `{ at }`: the place in it (a pill's).
          // `{ peek: true }`: beside this page, which stays as it is (G1). `{ among, origin }` (57): an image opens in the
          // host's viewer, paging through `among` and opening from `origin`.
          openWith: (file: unknown, options?: { ask?: boolean; at?: Record<string, string>; peek?: boolean; tab?: string; intent?: TabOpenIntent; viewState?: Record<string, unknown>; among?: unknown[]; origin?: { x: number; y: number; width: number; height: number } }) =>
            // A folder of the working copy, not a file: `{ workspace, folder }`, its list in this tab.
            typeof (file as { folder?: unknown } | null)?.folder === 'string'
              ? openWith({ ref: file as never })
              : withRef(file, (ref) =>
                openWith({
                  ref,
                  // The entry's own name beside the ref: the host titles the file's waiting tab with it.
                  ...(typeof (file as { name?: unknown } | null)?.name === 'string' && (file as { name: string }).name ? { fileName: (file as { name: string }).name } : {}),
                  ...(options?.viewState ? { viewState: options.viewState } : {}),
                  ...(options?.ask === true ? { ask: true } : {}),
                  ...(options?.at ? { at: options.at } : {}),
                  ...(options?.peek === true ? { peek: true } : {}),
                  ...(Object.hasOwn(options ?? {}, 'tab') ? { tab: options?.tab } : {}),
                  ...(Object.hasOwn(options ?? {}, 'intent') ? { intent: options?.intent } : {}),
                  ...openingViewArgs(options),
                })),
        }
      : {}),
    // API 23: 「转发」 — one file or several, the host's forward page; resolves once it is up (what is sent is the person's).
    // `{ onProgress, signal }`: a working copy's file is read first, and that can be followed and stopped as a download can.
    ...(forward ? { forward: (files: unknown, options?: FileTransferOptions) => withRefs(files, (refs) =>
      withTransfer(options, (transferId) => {
        const args = transferId === undefined ? { refs } : { refs, transferId };
        return forward(args);
      })) } : {}),
    ...(host.appFiles.reveal ? { reveal: (file: unknown) => withRef(file, (ref) => host.appFiles.reveal!({ ref })) } : {}),
    ...(host.appFiles.openIn ? { openInApps: () => host.appFiles.openInApps!({}), openIn: (file: unknown, app: string) => withRef(file, (ref) => host.appFiles.openIn!({ ref, app })) } : {}),
    ...(host.appFiles.openTerminal ? {
      terminalOffer: (place: { workspace: string }) => host.appFiles.terminalOffer!({ workspace: place.workspace }),
      openTerminal: (place: { workspace: string }) => host.appFiles.openTerminal!({ workspace: place.workspace }),
    } : {}),
  });
}

/** Accept one or more refs; reject invalid files at the App boundary. */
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

/** `refOf` throws on what is not a file; a verb answers that as a rejection, like every other. */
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
