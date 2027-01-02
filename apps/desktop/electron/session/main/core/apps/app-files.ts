import { agentCardOf, deviceCardOf, type AgentCardIdentity } from '@shared/extensions/agent-card';
import type { ExtensionAgentCard, ExtensionDeviceCard } from '@shared/extensions/bridge-protocol';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { revealFile } from '../app/file-handlers';
import { BrowserWindow, dialog, type WebContents } from 'electron';
import { resolveGuguHome, userIdFromSupabaseAccessToken } from '@gugu/core';
import { attachmentFileRef } from '@gugu/core/shared/ui/attachmentModels';
import { createBearerSupabaseClient } from '@gugu/core/cloud/bearerSupabaseClient';
import { fetchInChunks } from '@gugu/core/shared/inChunks';
import { recordFileOrigin, writeFileHandle } from '@gugu/core/local/files/fileSnapshots';
import {
  AppFileError,
  contentTypeOf,
  createAppFiles,
  dbFailure,
  requireHandedOr,
  sourceMessageIdsOf,
  tooLargeError,
  type ChatFileRef,
  type FileSurface,
} from '@shared/extensions/app-files-core';
import type { DraftCall, DraftReply } from '@shared/core/editor/draft';
import {
  APP_FILE_MAX_BYTES,
  workspaceAppFileChunk,
  type AppFileChunk,
  fileRefOf,
  chatListOptionsOf,
  fileSearchOf,
  folderOf,
  isWorkspace,
  workspaceFolder, workspaceSession,
  placeKey,
  placeOf,
  type AppFileEntry,
  type AppFolderRules,
  type AppFileOpened,
  type AppFileRef,
  type AppFileText,
  DEFAULT_TEXT_MAX_BYTES,
  type AppForwardFilesDetail,
  type AppFileUpload,
  type WorkspaceFileRef,
  type WorkspacePlace,
  type ChatPeekFile,
  type MountedFilePeek,
  type PeekTarget,
  type PreparedChatFile,
  FORWARD_MAX_BYTES,
} from '@shared/extensions/app-runtime-protocol';
import { appsService } from '@main/core/apps/apps-root';
import { keepInWindow } from '@main/core/keep-in-window';
import type { Keeping } from '../../../../../shared/keeping';
import { dialogWindowFor } from '@main/app/window';
import { askSaveTarget } from '@main/core/save-dialog';
import { fileSync, localFileService } from '@main/core/apps/file-sync';
import { createLocalAppFiles, workingCopyEntry, type LocalSurface } from '@main/core/apps/local-files';
import { REMOTE_WORKSPACE_MAX_FILE_BYTES } from '@gugu/session-core/session-record/contract';
import { workspaceFileText } from '@gugu/core/shared/workspaceUpload.mjs';
import { renderAppIcon } from '@main/core/apps/app-icon';
import { fileIconKey } from '@shared/extensions/app-icon';
import { claimantOf, openerChoice as chatOpenerChoice, requireOwnTabChoice } from '@shared/extensions/file-openers';
import { changedOnItsMachine, currentAccountAccessToken, desktopOpenIn, events, fileRuntime, forgetAccountFile, log, machineFileStreams, openStreamVersion, publishAccountFile, remoteMachines, resolveAccountFile, sessionHostLocale, streamedRange, streamGoesOn, uploadAccountKeptFile } from '../session-extension-services';
import { localizedManifestText } from '@shared/extensions/catalog';
import type { PackageMessageRow, PackageReads } from '@shared/extensions/attachment-install';
import { windowApps } from './app-window-state';
import { workingCopyMovedChannel } from '@shared/events/appEvents';
import type { ExtensionFileChangeBatch, PlaceVerb } from '@shared/extensions/bridge-protocol';
import { folderElsewhereRefusal } from '@shared/extensions/machine-call';
import { readOneVersion, uploadInParts } from '@shared/extensions/working-copy-upload';
import type { HandedFile } from '@main/core/apps/working-copy-files';
import { hearElsewhere, localRootOf } from './app-workspace-location';
import { windowWorkspaceRequest } from './app-workspace-account';
import { APP_OPEN_IN_MENU_METHOD, APP_REMEMBER_OPEN_IN_METHOD } from '@shared/extensions/host-actions';
import { isValidOpenInAppId } from '@shared/openInApps';
import { forgetMarkdownPictures, previewPicture, rememberMarkdownPictures } from './markdown-pictures';
import { rememberSavedFile } from './folder-file-actions';

/**
 * The enabled Apps, read once per listing: a list of a hundred files asks for each of its rows in one synchronous pass.
 * Never kept past that pass (摩擦单 F87): an App installed a moment ago names its files in the very next list — kept for
 * a second, the list the install's resync asked for could still name the old claimant, and nothing asked again.
 */
function enabledApps() {
  const owner = windowApps;
  if (!owner.enabled) {
    const service = appsService();
    owner.enabled = service.list().extensions.filter((entry) => service.isEnabled(entry.manifest.id));
    queueMicrotask(() => {
      owner.enabled = null;
    });
  }
  return owner.enabled;
}

/** Who opens a chat file of this kind here — the same choice a click makes (摩擦单 F39). */
async function claimant(typedName: string) {
  const { icons } = windowApps;
  const apps = enabledApps();
  const defaults = appsService().openWithDefaults();
  const candidate = claimantOf(typedName, apps.map((app) => app.manifest), 'chat', (key) => defaults[key] ?? null);
  if (!candidate) return null;
  const app = apps.find((entry) => entry.manifest.id === candidate.extensionId);
  const tab = app?.manifest.contributes.tabs.find((entry) => `${candidate.extensionId}.${entry.name}` === candidate.tabKind);
  // The icon the App declared for this kind of file (`fileIcons`, by the claim it matched): none is the generic mark, never its own icon.
  const fileIcon = tab?.fileIcons?.[candidate.suffix];
  const key = `${fileIconKey(candidate.tabKind, candidate.suffix)}@${app?.manifest.version ?? ''}`;
  if (!icons.has(key)) {
    const rendered = app && fileIcon ? await renderAppIcon(app.rootDir, fileIcon) : null;
    if (rendered && !('dataUrl' in rendered)) log.warn(`Extension ${candidate.extensionId} fileIcons ${candidate.suffix}: ${rendered.reason}`);
    // A detached window can decode this same file once its account is shown again.
    if (!rendered || 'dataUrl' in rendered) icons.set(key, rendered?.dataUrl ?? null);
    else if (!rendered.transient) icons.set(key, null);
  }
  return { suffix: candidate.suffix, state: candidate.state, app: { id: candidate.extensionId, name: localizedManifestText(candidate.app, sessionHostLocale()).name, icon: icons.get(key) ?? null } };
}

/**
 * `gugu.files` on the desktop (真源原则 13): every call names where its file is — a chat's workspace (the shared answers,
 * `app-files-core.ts`, with main's account, capability store and relay) or a session's working copy on this computer
 * (`local-files.ts`). Where the asking page is open plays no part: the only file it may touch without a capability is the
 * one the host handed it (`ctx.file`). Plus what only a desktop has: the system's open and save dialogs.
 */

export { AppFileError };

/**
 * Who asks, on the desktop: a page (or an App's program), and the one file the host handed it — the file a page was
 * opened for (`ctx.file`), or one an agent handed a program's tool call (F16). `asAgent`: done as that agent — a program's
 * call for it, or a page it works (owner 10-14).
 */
export interface DesktopFilePage {
  embedderId?: number | null;
  takeOpening?: () => PreparedChatFile | undefined;
  pageId: number;
  extensionId: string;
  handed: (AppFileRef & { id: string }) | null;
  /**
   * A person opened `handed` in this page from the host's UI (`@@@outside-file`): only then may it be read outside its
   * working copy. Not for a file an App opened, nor a page an agent works.
   */
  personOpened?: true;
  asAgent?: string | null;
  /** A page's own chat, as it was bound: already its resource container (`surfaceResourceChat`). */
  boundChat?: string | null;
  /** The active program call stamped by the host; pages have no call. */
  callId?: string;
  signal?: AbortSignal;
}


/** The account signed in here: its token and id; null when nobody is. */
async function signedIn(): Promise<{ token: string; userId: string } | null> {
  const token = await currentAccountAccessToken();
  const userId = token ? userIdFromSupabaseAccessToken(token) : null;
  return token && userId ? { token, userId } : null;
}

/**
 * Who people are: main reads the identity directory with the account's token itself — the page never does. In chunks
 * (`fetchInChunks`, @@@1666): past ~88 ids one `.in()` answers 502, so a group that big had no members at all.
 */
async function accounts(token: string, ids: readonly string[]) {
  const client = createBearerSupabaseClient(token, 'identity');
  return fetchInChunks([...new Set(ids)], async (chunk) => {
    const { data, error, status } = await client.from('users').select('id, display_name, avatar, type, owner_user_id').in('id', chunk);
    if (error) throw dbFailure({ error, status });
    return (data as { id: string; display_name: string | null; avatar: string | null; type: string | null; owner_user_id: string | null }[] | null) ?? [];
  });
}

const files = createAppFiles({
  resolveFile: resolveAccountFile,
  uploadKept: uploadAccountKeptFile,
  publishFile: publishAccountFile,
  forgetFile: forgetAccountFile,
  async account() {
    const me = await signedIn();
    if (!me) throw new AppFileError('failed', 'Not signed in');
    return me;
  },
  hasCapability: (appId, capability) => appsService().hasCapability(appId, capability),
  sync: fileSync,
  claimant,
  async identities(token, ids) {
    return (await accounts(token, ids)).map((user) => ({
      id: user.id,
      name: user.display_name,
      avatar: user.avatar,
      kind: user.type === 'agent' ? ('agent' as const) : ('human' as const),
    }));
  },
  // Faces are drawn in the window (lib/memberFaces.ts); main asks it. Imported when asked: the relay reaches back into
  // the bridge, which reads members from here. No window (gugu server, a window gone): members as they are, no faces.
  async faces(people) {
    const { drawMemberFaces } = await import('@main/core/apps/app-bridge-relay');
    return drawMemberFaces(people).catch((error: unknown) => {
      log.warn('[app-files] the window drew no member faces', { error: error instanceof Error ? error.message : String(error) });
      return {};
    });
  },
  warn: (message, data) => log.warn(`[app-files] ${message}`, data ?? {}),
});

/** The host's gugu-preview reads a chat document's place and files beside it as the signed-in person. */
export const { documentPlace, besideDocument } = files;

/** One account as `identities` reads it, for who published an App package (app-identity.ts `publisherOf`). */
export async function readAccount(id: string) {
  const me = await signedIn();
  if (!me) throw new AppFileError('failed', 'Not signed in');
  return (await accounts(me.token, [id]))[0] ?? null;
}

/** `<gugu-agent-picker>` (87): one of the person's agents as its button shows it; null: not theirs, removed, or unknown. */
export async function ownAgentCard(agentId: string): Promise<ExtensionAgentCard | null> {
  const me = await signedIn();
  if (!me) throw new AppFileError('failed', 'Not signed in');
  const id = agentId.replace(/^user:/, '');
  const { data, error, status } = await createBearerSupabaseClient(me.token, 'identity')
    .from('users').select('id, display_name, avatar, type, owner_user_id, device_id, removed_at').eq('id', id).maybeSingle();
  if (error) throw dbFailure({ error, status });
  const identity = data as (AgentCardIdentity & { avatar: string | null }) | null;
  if (!identity || identity.owner_user_id !== me.userId) return null;
  const [{ otherMachines }, { drawMemberFaces }] = await Promise.all([import('@main/core/sessions/session-family'), import('@main/core/apps/app-bridge-relay')]);
  const [devices, faces] = await Promise.all([
    otherMachines().deviceRows(),
    // No window to draw it (gugu server): the card without a face.
    drawMemberFaces([{ id, avatar: identity.avatar }]).catch((error: unknown) => {
      log.warn('[app-files] the window drew no agent face', { error: error instanceof Error ? error.message : String(error) });
      return {} as Record<string, string>;
    }),
  ]);
  return agentCardOf(identity, me.userId, devices, faces[id] ?? null);
}

/** The computer one of this account's agents is on; null: not theirs, removed, or on none. */
export async function ownAgentDevice(agentId: string): Promise<string | null> {
  const me = await signedIn();
  if (!me) throw new AppFileError('failed', 'Not signed in');
  const { data, error, status } = await createBearerSupabaseClient(me.token, 'identity')
    .from('users').select('device_id, owner_user_id, removed_at').eq('id', agentId.replace(/^user:/, '')).maybeSingle();
  if (error) throw dbFailure({ error, status });
  const agent = data as { device_id: string | null; owner_user_id: string | null; removed_at: string | null } | null;
  return agent && agent.owner_user_id === me.userId && !agent.removed_at ? agent.device_id : null;
}

/** `<gugu-device-picker own>` (89): a computer of this account as its button shows it; no id: this one; null: not theirs. */
export async function ownDeviceCard(deviceId: string | undefined): Promise<ExtensionDeviceCard | null> {
  const { otherMachines } = await import('@main/core/sessions/session-family');
  return deviceCardOf(await otherMachines().deviceRows(), deviceId);
}

/**
 * #7290 How main reads a card's message and signs its bytes for an install (`resolveAttachmentPackage`): as its reader —
 * the agent whose `app_install` named it, else the signed-in person (`chat.messages_by_id_as`, the chat's own rules: a
 * message they cannot read is not there). Asked only for a card by its message.
 */
export const packageReads: PackageReads = {
  async message(messageId, reader) {
    const me = await signedIn();
    if (!me) throw new AppFileError('failed', 'Not signed in');
    const client = createBearerSupabaseClient(me.token, 'chat');
    const { data, error } = await client.rpc('messages_by_id_as', { p_as: reader ?? me.userId, p_id: messageId });
    if (error) throw new AppFileError('failed', error.message);
    return ((data as unknown as PackageMessageRow[] | null) ?? [])[0] ?? null;
  },
  async open(source, reader) {
    const ref = attachmentFileRef(source);
    if (!ref) return null;
    const file = await resolveAccountFile(ref, reader);
    return file?.status === 'ready' ? file : null;
  },
};

/**
 * Who publishes an App installed from a folder (app-identity.ts): the account signed in as it is installed — an
 * agent's `app_install` runs with its owner's token. Nothing is read; none when nobody is signed in.
 */
export async function folderPublisher(): Promise<{ id: string } | undefined> {
  const me = await signedIn();
  return me ? { id: me.userId } : undefined;
}

const local = createLocalAppFiles({
  service: localFileService,
  sync: fileSync,
  hasCapability: (appId, capability) => appsService().hasCapability(appId, capability),
  self: files.self,
});

/** The chat side of a page: the chat file it was handed, if that is one. */
function chatSurface(page: DesktopFilePage): FileSurface {
  return {
    pageId: page.pageId,
    extensionId: page.extensionId,
    itemId: page.handed && 'chat' in page.handed ? page.handed.id : null,
    asAgent: page.asAgent ?? null,
    ...(page.callId ? { callId: page.callId } : {}),
    ...(page.signal ? { signal: page.signal } : {}),
  };
}

async function localFolder(page: DesktopFilePage, place: WorkspacePlace): Promise<LocalSurface & { projectId: string; workspaceId: string | null }> {
  const handed = page.handed && isWorkspace(page.handed) && placeKey(page.handed) === placeKey(place) ? page.handed.id : null;
  // Only the key that says where: a file's ref names its place and itself.
  const where: WorkspacePlace = { workspace: place.workspace };
  return { pageId: page.pageId, extensionId: page.extensionId, place: where, filePath: handed, ...(await localRootOf(where)) };
}

const isChat = (ref: AppFileRef): ref is ChatFileRef => !isWorkspace(ref);
const withId = (ref: AppFileRef, what: string): AppFileRef & { id: string } => {
  if (!('id' in ref)) throw new AppFileError('invalid', `${what} takes a file by its id`);
  return ref;
};

/** Whether this is the file the host handed the page: the file its tab names, whether just clicked or restored. */
const isHanded = (page: DesktopFilePage, ref: WorkspaceFileRef): boolean =>
  !!page.handed && isWorkspace(page.handed) && page.handed.workspace === ref.workspace && 'id' in ref && page.handed.id === ref.id;

/** The file outside its working copy a person opened in this page, as a file call carries it to its machine (`fileRootOf`). */
const handedOf = (page: DesktopFilePage): HandedFile =>
  page.handed && isWorkspace(page.handed) && page.personOpened ? { workspace: page.handed.workspace, id: page.handed.id } : null;

/**
 * An absolute path reaches one file only: the one the host handed this page. Every read and write of a file's bytes says so
 * where the file is (`fileRootOf`); this is for what never gets there — opening it, handing the path to a program.
 */
function checkAbsolute(page: DesktopFilePage, ref: WorkspaceFileRef): void {
  const named = 'id' in ref ? ref.id : ref.name;
  if (path.isAbsolute(named) && !isHanded(page, ref)) {
    throw new AppFileError('denied', 'Not permitted: an absolute path reaches only the file the host handed this page');
  }
}

/**
 * A file of this computer named by its absolute path, handed to a program here or opened in another tab: outside the
 * working copy, only the file a person opened in this page (`@@@outside-file`), as its bytes are (`fileRootOf`).
 */
async function outsideOnlyAsOpened(page: DesktopFilePage, ref: WorkspaceFileRef): Promise<void> {
  const named = 'id' in ref ? ref.id : ref.name;
  if (!path.isAbsolute(named)) return;
  const { fileRootOf } = await import('./working-copy-files');
  await fileRootOf(ref, named, handedOf(page));
}

export async function openAppFile(page: DesktopFilePage, args: { ref?: unknown; readOnly?: boolean; deferDetails?: boolean }): Promise<AppFileOpened> {
  const ref = fileRefOf(args.ref);
  const readOnly = args.readOnly === true ? { readOnly: true } : {};
  // Outside the working copy there is no live document, and it is only read (`@@@outside-file`).
  if (!isChat(ref) && path.isAbsolute('id' in ref ? ref.id : ref.name)) {
    if (!(await previewPicture(page, ref))) checkAbsolute(page, ref);
    return { entry: wholeFileEntry(ref.workspace, 'id' in ref ? ref.id : ref.name), docName: '', access: 'ro', self: await files.self(), chunked: true };
  }
  // Another machine's file is read there in pieces (`f.read`), read only, whatever it is: no live document across machines.
  if (!isChat(ref) && await elsewhereGated(page, ref)) {
    const name = 'id' in ref ? ref.id : ref.name;
    return { entry: workingCopyEntry({ workspace: ref.workspace }, name, null), docName: '', access: 'ro', self: await files.self(), chunked: true };
  }
  return isChat(ref)
    ? files.open(chatSurface(page), { ref, ...readOnly, deferDetails: args.deferDetails === true }, page.takeOpening?.())
    : local.open(await localFolder(page, ref), { ref: ref as WorkspaceFileRef, ...readOnly });
}

/** After `stale-epoch:<n>`: the same file at its new epoch. */
export async function reopenAppFile(page: DesktopFilePage, args: { ref?: unknown; readOnly?: boolean }): Promise<AppFileOpened> {
  const ref = withId(fileRefOf(args.ref), 'reopen');
  const readOnly = args.readOnly === true ? { readOnly: true } : {};
  return isChat(ref)
    ? files.reopen(chatSurface(page), { ref: ref as Extract<ChatFileRef, { id: string }>, ...readOnly })
    : local.reopen(await localFolder(page, ref), { ref: ref as WorkspaceFileRef & { id: string }, ...readOnly });
}

/** Let go of an open file: the grant goes, wherever the file lives. */
export function closeAppFile(page: DesktopFilePage, args: { docName?: string; ref?: ChatFileRef & { updatedAt?: string } }): Promise<void> {
  return files.close(chatSurface(page), args);
}

/**
 * The files of a chat the account's revisions named (#7257), as a reader reads them — a person, or an agent its page
 * works as: those still there, and the ids that are not (`groupChange`: `all`, every file of the chat).
 */
export async function changedGroupFiles(chatId: string, asAgent: string | null, wanted: { ids: readonly string[]; all: boolean }): Promise<{ entries: AppFileEntry[]; gone: string[] }> {
  return files.groupChange(chatId, wanted, { asAgent });
}

export async function listAppFiles(page: DesktopFilePage, args: { place?: unknown } & Record<string, unknown>): Promise<AppFileEntry[]> {
  const place = placeOf(args.place);
  const options = chatListOptionsOf(args, 'chat' in place);
  if ('chat' in place) return files.groupFiles(place.chat, { asAgent: page.asAgent ?? null, ...options });
  const { folder } = options;
  const there = await onItsMachine(page, place, 'filesList', { place, ...(folder === undefined ? {} : { folder }) });
  if (there.there) return there.value as AppFileEntry[];
  const { listAppFolder } = await import('./working-copy-files');
  return listAppFolder(page.extensionId, place, folder, page.pageId);
}

/** `f.read(offset, length)`: a stored chat file as it was opened (its entry's `updatedAt`) or a working copy, through the same range packet. */
export async function readAppFile(page: DesktopFilePage, args: { ref?: unknown; offset?: unknown; length?: unknown }): Promise<AppFileChunk> {
  const ref = fileRefOf(args.ref);
  const offset = Number(args.offset ?? 0);
  const length = Number(args.length ?? 0);
  if (isChat(ref)) return files.read(chatSurface(page), { ref: { ...ref, updatedAt: (args.ref as { updatedAt?: string })?.updatedAt }, offset, length });
  const picture = await previewPicture(page, ref);
  if (picture) {
    const { readWorkspaceChunk } = await import('../session-extension-services');
    return workspaceAppFileChunk(await readWorkspaceChunk(picture.directory, { path: picture.file, offset, length }));
  }
  return workspaceAppFileChunk(await workingCopyPiece(page, ref, offset, length));
}

/**
 * @@@working-copy-stream - a piece of a working copy's file on another of this account's machines that a device link
 * reaches: read from one stream of that file (`@@@machine-file-stream`) instead of one call per piece. The pieces a
 * reader asks for come front to back (whole-file reads, `f.read` in order); one that jumps starts the stream again there,
 * of the same version. A new read still asks `filesRead` of no bytes first: that call carries the App's gate on its machine
 * (manifest, working as an agent), which the stream itself does not repeat; its version pins the stream.
 * null = a machine no device link reaches: the caller reads its pieces the way its channel goes.
 * A linked machine never comes back null for how its link is doing: a link that will not open, or a stream that cannot
 * go on, fails the read loudly (the stream itself resumes over the link first, `openLinkStream`).
 */
async function streamedPiece(page: DesktopFilePage, ref: WorkspaceFileRef, offset: number, length: number) {
  const streams = machineFileStreams();
  if (!streams) return null;
  // The same gates as the call it replaces (`onItsMachine`), before any link is opened for it.
  const folder = await folderElsewhere(ref);
  if (folder) {
    const refusal = folderElsewhereRefusal('filesRead', (capability) => appsService().hasCapability(page.extensionId, capability));
    if (refusal) throw refusal;
  }
  const deviceId = folder?.deviceId ?? (await elsewhereGated(page, ref) ? (await sessionElsewhere(ref))?.deviceId : undefined);
  if (!deviceId) return null;
  const name = 'id' in ref ? ref.id : ref.name;
  const key = `app\0${page.pageId}\0${placeKey(ref)}\0${name}`;
  // A read going on from where it is goes on on its stream; any other piece asks the link first (streams or fails loudly).
  const goesOn = streamGoesOn(key, offset);
  if (!goesOn && !(await streams.linked(deviceId))) return null;
  // A jump inside an open stream keeps its version; a new read anchors one.
  let version = openStreamVersion(key);
  if (!version) {
    const anchor = await onItsMachine(page, ref, 'filesRead', { ref, offset: 0, length: 0 });
    if (!anchor.there) return null;
    const value = anchor.value as { size: number; etag: string };
    version = { size: value.size, etag: value.etag };
  }
  if (offset >= version.size) return { size: version.size, etag: version.etag, offset, data: '' };
  const handed = handedOf(page);
  let range: Awaited<ReturnType<typeof streamedRange>>;
  try {
    range = await streamedRange(key, deviceId, version, (at, stream, etag) => ({ ref, offset: at, stream, ...(etag ? { etag } : {}), ...(handed ? { handed } : {}) }), offset, length);
  } catch (error) {
    if (changedOnItsMachine(error)) throw new AppFileError('content-changed', `${pathOfRef(ref)} changed on its computer while it was read`);
    throw error;
  }
  return { size: range.size, etag: range.etag, offset, data: Buffer.from(range.bytes).toString('base64') };
}

/** A piece of a working copy's file, on the machine it is on. */
async function workingCopyPiece(page: DesktopFilePage, ref: WorkspaceFileRef, offset: number, length: number) {
  const streamed = await streamedPiece(page, ref, offset, length);
  if (streamed) return streamed;
  // @@@cloud-only-pieces - a machine no device link reaches (no SSH mapping, no tunnel link) has only its cloud channel,
  // where raw stream frames do not travel: its pieces stay one call each. They go when stream frames travel there too,
  // or when no such machine is left.
  const there = await onItsMachine(page, ref, 'filesRead', { ref, offset, length });
  if (there.there) return there.value as { size: number; etag: string; offset: number; data: string };
  const { readWorkingCopy } = await import('./working-copy-files');
  return readWorkingCopy(ref, 'id' in ref ? ref.id : ref.name, offset, length, handedOf(page));
}

/** What a page may do to a working copy's file, and that it names no absolute path it was not handed. */
function mayTouch(page: DesktopFilePage, ref: WorkspaceFileRef, capabilities: readonly ('files:read' | 'files:write')[], what: string): void {
  checkAbsolute(page, ref);
  requireHandedOr(isHanded(page, ref), (capability) => appsService().hasCapability(page.extensionId, capability), capabilities, what);
}

/**
 * What every way of reading a working copy's file or folder passes: the file the page may read, on a machine it may reach.
 * A call whose door says `needs: null` (it may be a chat's file) has no other gate, and what runs behind it reads unchecked.
 */
async function mayRead(page: DesktopFilePage, ref: WorkspaceFileRef, what: string): Promise<void> {
  mayTouch(page, ref, ['files:read', 'files:write'], what);
  await elsewhereGated(page, ref);
}

/** The file a whole-file call names, and that it may: the one handed to the page needs nothing, any other `capability`. */
function wholeFileRef(page: DesktopFilePage, value: unknown, capability: 'files:read' | 'files:write', what: string): WorkspaceFileRef & { id: string } {
  const ref = withId(fileRefOf(value), what);
  if (isChat(ref)) throw new AppFileError('invalid', `${what} takes a working copy's file: a chat's opens live (files.open)`);
  mayTouch(page, ref, [capability], `${what} on`);
  return ref as WorkspaceFileRef & { id: string };
}

/** One version of a working copy's file, on the machine it is on (`readOneVersion`). */
async function readWorkingCopyVersion(page: DesktopFilePage, ref: WorkspaceFileRef, reader: Pick<Parameters<typeof readOneVersion>[1], 'begin' | 'piece' | 'signal'>) {
  return await readOneVersion(async (offset, length) => {
    const piece = await workingCopyPiece(page, ref, offset, length);
    return { ...piece, data: workspaceAppFileChunk(piece).data };
  }, {
    ...reader,
    stopped,
    changing: () => new AppFileError('content-changed', `${pathOfRef(ref)} keeps changing on its computer while it is read`),
  }) as { size: number; etag: string } | null;
}

const versionKey = (ref: WorkspaceFileRef & { id: string }) => `${ref.workspace}\0${ref.id}`;

/**
 * `files.readText(file, { maxBytes })`: a working copy's text whole, in the file panel's pieces, on the machine it is on.
 * What it holds is the one answer to "is this text" (`workspaceFileText`); over `maxBytes` it is not read, only sized.
 */
/**
 * A working copy's file as read whole. One named by an absolute path is outside it (the host names the copy's own files by
 * their paths in it, `workspaceRelativeFile`): it is only read (`@@@outside-file`), and says so.
 */
function wholeFileEntry(workspace: string, id: string): AppFileEntry {
  return { ...workingCopyEntry({ workspace }, id, null), ...(path.isAbsolute(id) ? { readOnly: true } : {}) };
}

export async function readAppFileText(page: DesktopFilePage, args: { ref?: unknown; maxBytes?: unknown; transferId?: unknown }, onProgress?: (transferId: string, done: number, total: number) => void): Promise<AppFileText> {
  const ref = wholeFileRef(page, args.ref, 'files:read', 'readText');
  const { readVersions } = await import('./working-copy-files');
  const maxBytes = typeof args.maxBytes === 'number' ? Math.min(args.maxBytes, REMOTE_WORKSPACE_MAX_FILE_BYTES) : DEFAULT_TEXT_MAX_BYTES;
  const entry = wholeFileEntry(ref.workspace, ref.id);
  if (entry.readOnly) forgetMarkdownPictures(page.pageId);
  let pieces: Uint8Array[] = [];
  let tooLarge = 0;
  const read = await readWorkingCopyVersion(page, ref, {
    begin(size) {
      pieces = [];
      if (size <= maxBytes) return;
      tooLarge = size;
      return false;
    },
    piece(bytes, at, size) {
      pieces.push(bytes);
      if (typeof args.transferId === 'string') onProgress?.(args.transferId, at, size);
    },
  });
  if (!read) return { entry: { ...entry, size: tooLarge }, content: '', truncated: true, totalSize: tooLarge };
  if (!readVersions.has(page.pageId)) readVersions.set(page.pageId, new Map());
  readVersions.get(page.pageId)!.set(versionKey(ref), read.etag);
  const text = workspaceFileText(ref.id, Buffer.concat(pieces));
  if (entry.readOnly && page.extensionId === 'workspace' && page.personOpened && isHanded(page, ref)
    && !page.asAgent && !await elsewhereGated(page, ref)) {
    rememberMarkdownPictures(page, ref.id, ref.workspace, text?.text ?? '');
  }
  return { entry: { ...entry, size: read.size }, content: text?.text ?? '', ...(text ? { exact: text.exact } : { binary: true as const }), truncated: false, totalSize: read.size };
}

/**
 * `files.writeText(file, text)`: a working copy's text whole, in the upload's parts, checked on its machine against the
 * version this page read: `content-changed` when the disk moved on. A file deleted meanwhile is simply made again, as
 * saving does in an editor.
 */
export async function writeAppFileText(page: DesktopFilePage, args: { ref?: unknown; text?: unknown }): Promise<{ entry: AppFileEntry }> {
  const ref = wholeFileRef(page, args.ref, 'files:write', 'writeText');
  const { readVersions } = await import('./working-copy-files');
  if (typeof args.text !== 'string') throw new AppFileError('invalid', 'writeText(file, text) takes the text');
  const content = new Blob([args.text]);
  const read = readVersions.get(page.pageId)?.get(versionKey(ref)) ?? null;
  let etag: string | undefined;
  const send = (expectedEtag: string | null) => uploadInParts(async (part) => {
    const answer = await writeAppFileChunk(page, part) as { received: number; entry?: AppFileEntry; etag?: string };
    etag = answer.etag ?? etag;
    return answer;
  }, { workspace: ref.workspace }, [{ name: ref.id, blob: content }], undefined, { expectedEtag });
  const [entry] = await send(read).catch(async (error: unknown) => {
    const code = (error as { code?: unknown } | null)?.code;
    if (code === 'content-changed' && !(await appFileExists(page, { ref }))) return send(null);
    // Written without reading it first, and it is there: what it holds was never seen.
    if (code === 'name-taken') throw new AppFileError('content-changed', `${ref.id} is there already: read it first`);
    throw error;
  });
  if (!readVersions.has(page.pageId)) readVersions.set(page.pageId, new Map());
  readVersions.get(page.pageId)!.set(versionKey(ref), etag!);
  return { entry: entry! };
}

/**
 * `files.onChanged({ workspace, id }, fn)`: one file. On its own computer from the change feed; on another — a session's
 * working copy or a project folder alike — from the event that machine's file changes already reach the window as
 * (`app-file-watches-elsewhere`).
 */
export async function watchAppFile(page: DesktopFilePage, value: unknown, hear: (change: ExtensionFileChangeBatch) => void): Promise<() => void> {
  const ref = wholeFileRef(page, value, 'files:read', 'onChanged');
  if (await elsewhereGated(page, ref)) return hearElsewhere(ref.workspace, { file: ref.id }, hear);
  const { watchWorkingCopyFile } = await import('./working-copy-files');
  return watchWorkingCopyFile(ref, ref.id, hear, handedOf(page));
}

/** `files.onChanged({ workspace, folder }, fn)`: what changed below a folder, on a machine the page may reach, as one file is heard. */
export async function watchAppFolder(page: DesktopFilePage, place: WorkspacePlace, folder: string | undefined, hear: (change: ExtensionFileChangeBatch) => void): Promise<() => void> {
  if (await elsewhereGated(page, place)) return hearElsewhere(place.workspace, { folder: folder ?? '' }, hear);
  const { watchWorkingCopy } = await import('./working-copy-files');
  return watchWorkingCopy(place, folder, hear);
}

/** `files.exists(file)`: whether a working copy's file is there now, on the machine it is on. */
export async function appFileExists(page: DesktopFilePage, args: { ref?: unknown }): Promise<boolean> {
  const ref = wholeFileRef(page, args.ref, 'files:read', 'exists');
  return workingCopyPiece(page, ref, 0, 0).then(() => true, (error: unknown) => {
    const code = (error as { code?: unknown } | null)?.code;
    if (code === 'not-found' || code === 'invalid') return false;
    throw error;
  });
}

/**
 * `files.draft`: a file's unsaved edits, on the machine the file is on, under the key its old editor used there too: its own
 * table, project and workspace, and its path in the working copy, so what that editor left is found.
 */
export async function appFileDraft(page: DesktopFilePage, args: { ref?: unknown } & DraftCall): Promise<DraftReply> {
  const ref = wholeFileRef(page, args.ref, 'files:read', 'draft');
  const window = windowWorkspaceRequest();
  const call = draftCall(args);
  const there = await onItsMachine(page, ref, 'filesDraft', { ref, ...call });
  if (there.there) return there.value as DraftReply;
  if (window) return window.draft(ref.workspace, ref.id, call);
  return draftHere(ref, call);
}

/** What a page or another machine sent, as a `DraftCall`. */
export function draftCall({ text, baseId, base, withBase }: DraftCall | Record<string, unknown>): DraftCall {
  return {
    ...(text === undefined ? {} : { text: text === null ? null : String(text) }),
    ...(typeof baseId === 'string' ? { baseId } : {}),
    ...(typeof base === 'string' ? { base } : {}),
    ...(withBase === true ? { withBase } : {}),
  };
}

/** On this machine: the page that named the file was let through where it is. */
export async function draftHere(ref: WorkspaceFileRef & { id: string }, call: DraftCall): Promise<DraftReply> {
  const { projectId, workspaceId, workspaceRoot } = await localRootOf({ workspace: ref.workspace });
  return (await fileRuntime()).editorDraft(workspaceRoot, projectId, workspaceId ?? ref.workspace, ref.id, call);
}

/**
 * Whether a working copy is a session's on another of the person's machines — whose files only an App with
 * `files:read:all-machines` reads (list, pieces, open, save). Refused, said why, without it; false for this computer's.
 */
async function elsewhereGated(page: DesktopFilePage, place: WorkspacePlace): Promise<boolean> {
  if (!(await folderElsewhere(place)) && !(await sessionElsewhere(place))) return false;
  if (!appsService().hasCapability(page.extensionId, 'files:read:all-machines')) {
    throw new AppFileError('denied', 'Not permitted: a working copy on another of your computers needs "files:read:all-machines"');
  }
  return true;
}

/** A project folder's machine when that is another one; null for this computer's, and for any other kind of place. */
async function folderElsewhere(place: WorkspacePlace): Promise<{ deviceId: string } | null> {
  const folder = workspaceFolder(place);
  if (!folder) return null;
  const otherMachines = await remoteMachines();
  return (await otherMachines().isThisDevice(folder.deviceId)) ? null : { deviceId: folder.deviceId };
}

/** A session's working copy on another of the person's machines, and that session's project there; null for this computer's. */
async function sessionElsewhere(place: WorkspacePlace): Promise<{ sessionId: string; projectId: string | null; deviceId: string } | null> {
  const sessionId = workspaceSession(place);
  if (!sessionId) return null;
  const { sessionMachine } = await import('./app-programs-elsewhere');
  const machine = await sessionMachine(sessionId);
  return machine ? { sessionId, projectId: machine.projectId, deviceId: machine.deviceId } : null;
}

/**
 * A working copy's file call (`machine: 'place'`) for a session on another of the person's machines: done there, by the
 * same `machineVerbs` that machine's own pages reach. `{ there: false }` for a working copy on this computer.
 */
async function onItsMachine(page: DesktopFilePage, place: WorkspacePlace, method: PlaceVerb, args: Record<string, unknown>) {
  const { callOnSessionMachine } = await import('./app-programs-elsewhere');
  const folder = await folderElsewhere(place);
  if (folder) {
    const refusal = folderElsewhereRefusal(method, (capability) => appsService().hasCapability(page.extensionId, capability));
    if (refusal) throw refusal;
    const manifest = appsService().get(page.extensionId).manifest;
    return callOnSessionMachine({ extensionId: page.extensionId, manifest }, { deviceId: folder.deviceId }, method, args, page.asAgent != null);
  }
  const session = workspaceSession(place);
  if (!session) return { there: false } as const;
  if (!(await elsewhereGated(page, place))) return { there: false } as const;
  const manifest = appsService().get(page.extensionId).manifest;
  return callOnSessionMachine({ extensionId: page.extensionId, manifest }, session, method, args, page.asAgent != null, handedOf(page) ?? undefined);
}

/** Across every chat whoever the page works as is in (`files:read`, checked at the door): by a piece of the path; opened last. */
export async function appFileViewPreferences(page: DesktopFilePage, args: { place?: unknown; showAppData?: boolean }) {
  const place = placeOf(args.place);
  if (!('chat' in place)) throw new AppFileError('invalid', 'Folder preferences belong to a chat');
  return files.viewPreferences(place.chat, args.showAppData, page.asAgent ? null : page.boundChat);
}

export async function searchAppFiles(page: DesktopFilePage, args: unknown): Promise<AppFileEntry[]> {
  return files.search(fileSearchOf(args), { asAgent: page.asAgent ?? null });
}

export async function recentAppFiles(page: DesktopFilePage, args: unknown): Promise<AppFileEntry[]> {
  const { limit } = fileSearchOf(args);
  return files.recent(limit === undefined ? {} : { limit }, { asAgent: page.asAgent ?? null });
}

/** A name in a working copy's folder: its path there. */
const inFolder = (folder: string | undefined, name: string) => path.posix.join((folder ?? '').replace(/^\/+/, ''), name);

/** What shows a working copy's file follows it, wherever the call was made: on this computer, its own panes. */
function movedInWorkingCopy(ref: AppFileRef, from: string, to: string | null): void {
  if (isWorkspace(ref)) events.emit(workingCopyMovedChannel, { workspace: ref.workspace, from, to });
}
const pathOfRef = (ref: AppFileRef) => ('id' in ref ? ref.id : ref.name);

/** A working copy's file is the disk's: none is made read-only here. */
function noReadOnlyInWorkingCopy(readOnly: unknown): void {
  if (readOnly !== undefined && readOnly !== false) throw new AppFileError('invalid', "readOnly is for a chat's files: a working copy's file is the disk's");
}

/** A4 A working copy's file comes from no message: one asked to is refused, said why — never written without them. */
function noSourceMessagesInWorkingCopy(sourceMessageIds: unknown): void {
  if (sourceMessageIdsOf(sourceMessageIds).length > 0) {
    throw new AppFileError('invalid', "A working copy's file comes from no message: sourceMessageIds is for a chat's files");
  }
}

export async function createAppFile(
  page: DesktopFilePage,
  args: { place?: unknown; name: string; content: string; sourceMessageIds?: unknown; folder?: unknown; ifExists?: unknown; readOnly?: unknown },
): Promise<AppFileEntry> {
  const place = placeOf(args.place);
  const file = { name: args.name, content: args.content };
  if ('chat' in place) return files.create(place.chat, { ...file, sourceMessageIds: args.sourceMessageIds, folder: args.folder, ifExists: args.ifExists, readOnly: args.readOnly }, { asAgent: page.asAgent ?? null, extensionId: page.extensionId });
  noSourceMessagesInWorkingCopy(args.sourceMessageIds);
  noReadOnlyInWorkingCopy(args.readOnly);
  if (args.ifExists !== undefined) throw new AppFileError('invalid', "ifExists is for a chat's files: a working copy's name already there is name-taken");
  const named = { ...file, name: inFolder(folderOf(args.folder), args.name) };
  const there = await onItsMachine(page, place, 'filesCreate', { place, ...named });
  if (there.there) return there.value as AppFileEntry;
  return local.create(await localFolder(page, place), named);
}

export async function renameAppFile(page: DesktopFilePage, args: { ref?: unknown; name: string }): Promise<AppFileEntry> {
  const ref = fileRefOf(args.ref);
  if (isChat(ref)) return files.rename(chatSurface(page), { ref, name: args.name });
  const there = await onItsMachine(page, ref, 'filesRename', { ref, name: args.name });
  const entry = there.there ? there.value as AppFileEntry : await local.rename(await localFolder(page, ref), { ref: ref as WorkspaceFileRef, name: args.name });
  movedInWorkingCopy(ref, pathOfRef(ref), entry.id);
  return entry;
}

/** 「设为临时 / 一直保留」: a chat file's cloud copy (a working copy's file has none). */
export async function keepAppFile(page: DesktopFilePage, args: { refs?: unknown; how?: unknown }): Promise<{ changed: number }> {
  const refs = (Array.isArray(args.refs) ? args.refs : []).map((ref: unknown) => fileRefOf(ref));
  if (refs.some((ref) => !isChat(ref))) throw new AppFileError('invalid', "A working copy's file has no cloud copy to keep");
  return files.keep(chatSurface(page), { refs: refs as ChatFileRef[], how: args.how });
}

/** 子文件夹: a chat's folder at `path`, made all the way down (one already there is answered as it is). */
export async function makeAppFolder(page: DesktopFilePage, args: { place?: unknown; path?: unknown }): Promise<AppFileEntry> {
  const place = placeOf(args.place);
  if ('chat' in place) return files.mkdir(place.chat, { path: args.path }, { asAgent: page.asAgent ?? null });
  const there = await onItsMachine(page, place, 'filesMkdir', { place, path: args.path });
  if (there.there) return there.value as AppFileEntry;
  return local.mkdir(await localFolder(page, place), { path: String(args.path ?? '') });
}

/** A chat folder's rules, read and replaced as whoever the page acts for: a working copy has none. */
function rulesChat(args: { place?: unknown }): string {
  const place = placeOf(args.place);
  if (!('chat' in place)) throw new AppFileError('invalid', "Folder rules are a chat's: files.rules({ chat })");
  return place.chat;
}
export async function appFolderRules(page: DesktopFilePage, args: { place?: unknown }): Promise<AppFolderRules> {
  return files.rules(rulesChat(args), { asAgent: page.asAgent ?? null });
}
export async function setAppFolderRules(page: DesktopFilePage, args: { place?: unknown; rules?: unknown; revision?: unknown }): Promise<AppFolderRules> {
  return files.setRules(rulesChat(args), { rules: args.rules, revision: args.revision }, { asAgent: page.asAgent ?? null });
}

/** 子文件夹: a chat's file or folder into another folder, renamed too when `name` is given. */
export async function moveAppFile(page: DesktopFilePage, args: { ref?: unknown; folder?: unknown; name?: unknown }): Promise<AppFileEntry> {
  const ref = fileRefOf(args.ref);
  if (isChat(ref)) return files.move(chatSurface(page), { ref, folder: args.folder, name: args.name });
  const target = { ...(args.folder === undefined ? {} : { folder: folderOf(args.folder) }), ...(typeof args.name === 'string' ? { name: args.name } : {}) };
  const there = await onItsMachine(page, ref, 'filesMove', { ref, ...target });
  const entry = there.there ? there.value as AppFileEntry : await local.move(await localFolder(page, ref), { ref: ref as WorkspaceFileRef, ...target });
  movedInWorkingCopy(ref, pathOfRef(ref), entry.id);
  return entry;
}

export async function removeAppFile(page: DesktopFilePage, args: { ref?: unknown }): Promise<void> {
  const ref = fileRefOf(args.ref);
  if (isChat(ref)) return files.remove(chatSurface(page), { ref });
  const there = await onItsMachine(page, ref, 'filesRemove', { ref });
  if (!there.there) await local.remove(await localFolder(page, ref), { ref: ref as WorkspaceFileRef });
  movedInWorkingCopy(ref, pathOfRef(ref), null);
}

/** One part of a file going into a working copy, on the machine it is on (`files.upload` with bytes). */
export async function writeAppFileChunk(page: DesktopFilePage, args: Record<string, unknown>): Promise<unknown> {
  const place = placeOf(args.place);
  if ('chat' in place) throw new AppFileError('invalid', "A chat's file is uploaded whole: files.upload");
  const there = await onItsMachine(page, place, 'filesWriteChunk', args);
  if (there.there) return there.value;
  const { writeWorkingCopyChunk } = await import('./working-copy-files');
  return writeWorkingCopyChunk(place, args as never);
}

/** A working copy's file or folder in this computer's file manager (another machine's has none here). */
export async function revealAppFile(page: DesktopFilePage, args: { ref?: unknown }): Promise<void> {
  const ref = fileRefOf(args.ref);
  if (isChat(ref)) throw new AppFileError('invalid', "A chat's file is on no folder of this computer");
  await revealFile(await localPathOf(page, ref, 'revealing'));
}

/** Where a working copy's file or folder is on this computer, for what hands it to another program; it passes what reading it does. */
async function localPathOf(page: DesktopFilePage, ref: WorkspaceFileRef, what: string, follow = false): Promise<string> {
  if ((await sessionElsewhere(ref)) || (await folderElsewhere(ref))) throw new AppFileError('invalid', 'This file is on another computer');
  await mayRead(page, ref, what);
  await outsideOnlyAsOpened(page, ref);
  return local.localPath(await localFolder(page, ref), { ref, follow });
}

/**
 * Where a working copy's file is on this computer, for the host's file menu (@@@one-open-in): its programs and its folder
 * are the host's rows, run on this path. Null for a chat's file and one on another computer, which this computer opens
 * by its link or not at all. Read-checked as `files.openIn` was: `files:read`, and an outside file only as opened.
 */
export async function appFileHerePath(page: DesktopFilePage, ref: AppFileRef): Promise<string | null> {
  if (isChat(ref) || (await sessionElsewhere(ref)) || (await folderElsewhere(ref))) return null;
  return localPathOf(page, ref, 'opening', true);
}

/** The programs a working copy's folder can be opened in on this computer (the project's own list). */
export async function appOpenInApps(page: DesktopFilePage): Promise<Array<{ id: string; label: string }>> {
  const { invokeInEmbedder } = await import('./app-bridge-relay');
  return invokeInEmbedder(page.embedderId ?? null, APP_OPEN_IN_MENU_METHOD, {}) as Promise<Array<{ id: string; label: string }>>;
}

/**
 * 「用 VS Code 打开」: a working copy's folder in a program of this computer, as the project's tab menu opens the project.
 * A file is not opened here: its programs are the system's for that file, in the host's file menu (@@@one-open-in).
 */
export async function openAppFileIn(page: DesktopFilePage, args: { ref?: unknown; app?: unknown }): Promise<void> {
  const ref = fileRefOf(args.ref);
  if (isChat(ref)) throw new AppFileError('invalid', "A chat's file is on no folder of this computer");
  if (!isValidOpenInAppId(args.app)) throw new AppFileError('invalid', 'Say which program, as files.openInApps lists it');
  const target = await localPathOf(page, ref, 'opening', true);
  if (!(await fs.stat(target)).isDirectory()) throw new AppFileError('invalid', "files.openIn opens a folder; a file's programs are in gugu's menu for it (showContextMenu with its file)");
  const desktop = await desktopOpenIn();
  await desktop.openIn({ app: args.app, path: target }).catch((error: unknown) => {
    throw new AppFileError('failed', error instanceof Error ? error.message : String(error));
  });
  // The program is open: failing to remember it is not failing to open (the App would offer to open it again).
  try {
    const { invokeInEmbedder } = await import('./app-bridge-relay');
    await invokeInEmbedder(page.embedderId ?? null, APP_REMEMBER_OPEN_IN_METHOD, args.app);
  } catch (error) {
    log.warn('[app-files] could not remember the program last opened', { app: args.app, error: error instanceof Error ? error.message : String(error) });
  }
}

/** A file's next content (G1): a chat's stored file gets new content in place; a working copy's file is written over. */
export async function replaceAppFile(page: DesktopFilePage, args: { ref?: unknown; file?: unknown; expectedUpdatedAt?: unknown }): Promise<AppFileEntry> {
  const ref = fileRefOf(args.ref);
  const file = args.file as AppFileUpload;
  if (isChat(ref)) return files.replace(chatSurface(page), { ref, file, expectedUpdatedAt: args.expectedUpdatedAt });
  if (args.expectedUpdatedAt !== undefined && args.expectedUpdatedAt !== null) throw new AppFileError('invalid', "A working copy's file is written over as it is: replace it without expectedUpdatedAt");
  return local.replace(await localFolder(page, ref), { ref: ref as WorkspaceFileRef, file });
}

/**
 * Whether whoever reads may delete each file, in the order asked: a chat file's answer is the database's (its delete's own
 * rule); a working copy's is what the App may do: `files:write`, wherever the working copy is.
 */
export async function appFilesCanDelete(page: DesktopFilePage, args: { refs?: unknown }): Promise<boolean[]> {
  const refs = (Array.isArray(args.refs) ? args.refs : []).map((ref: unknown) => fileRefOf(ref));
  const chat = await files.canDelete(chatSurface(page), { refs: refs.filter(isChat) });
  let next = 0;
  const mayWrite = appsService().hasCapability(page.extensionId, 'files:write');
  return refs.map((ref) => (isChat(ref) ? chat[next++]! : mayWrite));
}

/** `files.copy`: a writable copy of a chat file. A working copy's file is copied on its disk, not here: said so. */
export async function copyAppFile(page: DesktopFilePage, args: { ref?: unknown; name?: unknown; folder?: unknown }): Promise<AppFileEntry> {
  const ref = fileRefOf(args.ref);
  if (!isChat(ref)) throw new AppFileError('invalid', "files.copy copies a chat's file: a working copy's file is never read-only here");
  return files.copy(chatSurface(page), { ref, name: args.name, folder: args.folder });
}

/** A chat file as it is now, as the Files App's own download reads it: a live text file's text, a stored file's bytes. */
export async function appFileNow(page: DesktopFilePage, args: { ref: ChatFileRef }) {
  return files.downloadSource(chatSurface(page), args);
}

/** Internal upload metadata; the page-lease layer first requires the exact live call's handed-file proof. */
export async function appFilePayloadMetadata(page: DesktopFilePage, args: { ref: ChatFileRef }) {
  return files.payloadMetadata(chatSurface(page), args);
}

/** Into a chat's workspace or a session's working copy, as the call names it. */
export async function uploadAppFiles(
  page: DesktopFilePage,
  place: unknown,
  uploads: readonly AppFileUpload[],
  sourceMessageIds?: unknown,
  folder?: unknown,
  keep?: unknown,
  readOnly?: unknown,
): Promise<AppFileEntry[]> {
  const where = placeOf(place);
  // A program acting for an agent uploads as that agent (G5): the chat's door judges the agent, the rows are its.
  if ('chat' in where) return files.upload(where.chat, uploads, { asAgent: page.asAgent ?? null, sourceMessageIds, folder, keep, readOnly });
  noSourceMessagesInWorkingCopy(sourceMessageIds);
  noReadOnlyInWorkingCopy(readOnly);
  return uploadInParts((part) => writeAppFileChunk(page, part) as never, where, uploads.map((file) => ({ name: file.name, blob: new Blob([file.bytes]) })), folderOf(folder));
}

export const messageToShow = files.messageToShow;

export { FORWARD_MAX_BYTES };

/**
 * `files.forward`: a chat's files go by reference. A working copy's file is in no chat to refer to, so what it holds goes:
 * read here, on the machine it is on, so one that cannot be read is said before anyone picks a chat.
 */
export async function forwardTargets(page: DesktopFilePage, args: { refs?: unknown; transferId?: unknown }, report?: (transferId: string, done: number, total: number) => void): Promise<AppForwardFilesDetail> {
  if (!Array.isArray(args.refs)) throw new AppFileError('invalid', 'files.forward(files): give one file or more');
  const refs = args.refs.map(fileRefOf);
  const chatRefs = refs.filter(isChat);
  if (chatRefs.length === refs.length) return files.forwardTargets(chatSurface(page), { refs: chatRefs });
  if (chatRefs.length > 0) throw new AppFileError('invalid', 'files.forward(files): the files are of one place');
  for (const ref of refs) await mayRead(page, ref as WorkspaceFileRef, 'forwarding');
  // A transfer the page follows and can stop, as a download is.
  const transferId = typeof args.transferId === 'string' ? args.transferId : null;
  const stop = new AbortController();
  const key = downloadKey(page, transferId);
  if (transferId) downloads.set(key, stop);
  try {
    const copies: Array<{ name: string; bytes: Uint8Array<ArrayBuffer> }> = [];
    let held = 0;
    for (const ref of refs) {
      const bytes = await wholeWorkingCopyFile(page, ref as WorkspaceFileRef, FORWARD_MAX_BYTES - held, stop.signal, (done, size) => { if (transferId) report?.(transferId, done, size); });
      held += bytes.byteLength;
      copies.push({ name: path.basename(pathOfRef(ref as WorkspaceFileRef)), bytes });
    }
    return { copies };
  } finally {
    downloads.delete(key);
  }
}
export const chatMembersOf = files.members;
/** Host permission UI only; App content access still goes through chat:read. */
export const unreadBindingChatChoices = () => files.chats();
/**
 * #1927 The host's conversation binding only (app-unread-bindings.ts), read as the signed-in person: the chat is the one
 * the binding names, never an App's argument, and the caller keeps what the App may see of each entry.
 */
export const boundConversationFiles = {
  list: (chatId: string, folder: string | undefined) => files.groupFiles(chatId, folder === undefined ? {} : { folder }),
  read: (chatId: string, filePath: string, maxBytes: number) => files.readAtPath(chatId, filePath, maxBytes),
  resourceChat: (chatId: string) => files.resourceChat(chatId),
};
export const chatsOf = files.chats;
export const surfaceChatOf = files.chat;
export const resourceChatOf = files.resourceChat;
export const chatOfItem = files.chatOf;
export const groupFiles = files.groupFiles;
export const groupFile = files.groupFile;
export const viewedAmong = files.viewedAmong;
/** A page naming a chat file to open: refused, as `openWithTarget` would, before anything is read. */
export const mayOpen = (page: DesktopFilePage, itemId: string): void => files.mayName(chatSurface(page), itemId, 'opening');

/** An App opened in a chat other than as a page of its own: the file it names there (made the first time), or its files there. */
export function appInChat(chatId: string, appId: string, existingOnly = false) {
  const service = appsService();
  const manifest = service.list().extensions.find((entry) => entry.manifest.id === appId && service.isEnabled(appId))?.manifest;
  return files.appInChat(chatId, manifest, existingOnly);
}

/**
 * Who opens a chat file of this kind: the most specific claim, or the person's 「始终用它」 — what a click opens; with
 * `ask`, every App that opens it, for the person to pick (「用别的 App 打开」, 摩擦单 F2); `none` when nobody here does —
 * the group's panel offers the App that would (161 10-15). One answer for a page's `gugu.files.openWith` and the shell's
 * own ways in (an App card's 「Open」, a file link).
 */
export function openerChoice(typedName: string, ask = false) {
  const manifests = enabledApps().map((entry) => entry.manifest);
  const defaults = appsService().openWithDefaults();
  return chatOpenerChoice(typedName, manifests, 'chat', (key) => defaults[key] ?? null, ask);
}

/** A page's own claiming tab uses the same enabled Apps, without reading openWithDefaults. */
export function ownTabChoice(typedName: string, appId: string, tab: string) {
  return requireOwnTabChoice(typedName, enabledApps().map((entry) => entry.manifest), 'chat', appId, tab);
}

/**
 * 「用 X 打开」, gated like saving the file: a chat file — who opens it, for the window that shows the chat to open
 * (`AppOpenWithDetail`); a session's working-copy file — which file of which session, for the window that shows the page
 * to open in that session's pane the way a click there does (the same resolver, on this computer or another: the window
 * reaches the session's machine as its own file panel does). Beside the page (`peek`, G1), and always for a project's file
 * (no session's pane holds it): which file in which workspace, for the window to open in the page's own slot.
 */
/**
 * @@@above-the-copy - a file the Folder App lists above a working copy, pressed by the person: it opens as their own click on
 * it would — a session's in its pane (`person`), a group folder's beside the page as its own files are — so the page it
 * opens in may read it (`@@@outside-file`). Never for a page an agent works.
 */
async function aboveTheCopy(page: DesktopFilePage, ref: WorkspaceFileRef, name: string, ask: boolean) {
  if (page.extensionId !== 'workspace' || page.asAgent || !path.isAbsolute(name)) return null;
  const session = workspaceSession(ref);
  const copy = await localFolder(page, ref);
  const { canonicalPath, inWorkingCopy } = await import('@gugu/session-core/files');
  if (inWorkingCopy(copy.workspaceRoot, canonicalPath(name)) !== null) return null;
  if (!(await fs.stat(name).catch(() => null))?.isFile()) throw new AppFileError('not-found', `No file ${name} on this computer`);
  if (session) return { kind: 'session' as const, target: { sessionId: session, projectId: copy.projectId, deviceId: null, path: name, ask, person: true as const } };
  if (!copy.workspaceId) throw new AppFileError('not-found', `${name} is in no workspace this computer has open`);
  return { kind: 'peek' as const, target: { kind: 'folder' as const, place: { workspace: ref.workspace }, projectId: copy.projectId, workspaceId: copy.workspaceId, path: name, absolutePath: name, name: path.basename(name), ask } };
}

export async function openWithTarget(
  page: DesktopFilePage,
  args: { ref?: unknown; ask?: boolean; peek?: boolean },
): Promise<
  | { kind: 'chat'; target: { chatId: string; itemId: string; name: string; typedName: string; file: ChatPeekFile; opening?: PreparedChatFile } }
  | { kind: 'session'; target: { sessionId: string; projectId: string | null; deviceId: string | null; path: string; ask: boolean; person?: true } }
  | { kind: 'peek'; target: Extract<PeekTarget, { kind: 'folder' }> | MountedFilePeek }
> {
  const ref = fileRefOf(args.ref);
  if (isChat(ref)) return { kind: 'chat', target: await files.openTarget(chatSurface(page), { ref }) };
  const name = 'id' in ref ? ref.id : ref.name;
  const ask = args.ask === true;
  // A session's working copy on another machine: gated as opening it read-only (the file the page was handed needs nothing).
  const elsewhere = await sessionElsewhere(ref);
  if (elsewhere) {
    mayTouch(page, ref, ['files:read', 'files:write'], 'opening');
    return { kind: 'session', target: { sessionId: elsewhere.sessionId, projectId: elsewhere.projectId, deviceId: elsewhere.deviceId, path: name, ask } };
  }
  // @@@group-folder-elsewhere - a group folder on another machine names only its path there: the window opens that folder
  // on that machine (MountedFilePeek) and shows the file beside the page as it shows one of this computer's.
  const there = await folderElsewhere(ref);
  if (there) {
    mayTouch(page, ref, ['files:read', 'files:write'], 'opening');
    await elsewhereGated(page, ref);
    const folder = workspaceFolder(ref)!.path;
    // That machine's own path: a Windows root keeps its separator.
    const join = /^[A-Za-z]:\\/.test(folder) ? path.win32.join : path.posix.join;
    return { kind: 'peek', target: { kind: 'mounted', place: { workspace: ref.workspace }, deviceId: there.deviceId, folder, path: name, absolutePath: join(folder, name), name: path.posix.basename(name), ask } };
  }
  const above = await aboveTheCopy(page, ref, name, ask);
  if (above) return above;
  await outsideOnlyAsOpened(page, ref);
  const copy = await localFolder(page, ref);
  const found = await local.openTarget(copy, { ref: ref as WorkspaceFileRef });
  const session = workspaceSession(found.place);
  if (args.peek || !session) {
    if (!copy.workspaceId) throw new AppFileError('not-found', `${found.name} is in no workspace this computer has open`);
    const { place } = found;
    return { kind: 'peek', target: { kind: 'folder', place, projectId: copy.projectId, workspaceId: copy.workspaceId, path: found.path, absolutePath: path.join(copy.workspaceRoot, found.path), name: found.name, ask } };
  }
  return { kind: 'session', target: { sessionId: session, projectId: copy.projectId, deviceId: null, path: found.path, ask } };
}

/**
 * What the person picks in the host's own file picker (reached only inside their gesture, which
 * the preload checked). Cancelled is an empty list. Sizes are checked before anything is read.
 * Each file stays where it is: this machine reads its bytes there (`file-origins`), as it reads a
 * file the person sent from the composer, and never fetches them back.
 */
export async function pickFilesToUpload(owner: WebContents | null): Promise<AppFileUpload[]> {
  const window = dialogWindowFor(owner ? BrowserWindow.fromWebContents(owner) : null);
  const options = { properties: ['openFile', 'multiSelections'] as ('openFile' | 'multiSelections')[] };
  const picked = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
  if (picked.canceled) return [];
  const sizes = await Promise.all(picked.filePaths.map(async (file) => ({ file, size: (await fs.stat(file)).size })));
  const tooLarge = sizes.filter(({ size }) => size > APP_FILE_MAX_BYTES).map(({ file }) => path.basename(file));
  if (tooLarge.length > 0) throw tooLargeError(tooLarge);
  return Promise.all(
    sizes.map(async ({ file }) => {
      const bytes = await fs.readFile(file);
      await recordFileOrigin(resolveGuguHome(process.env), createHash('sha256').update(bytes).digest('hex'), file);
      return {
        name: path.basename(file),
        contentType: contentTypeOf(file),
        bytes: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
      };
    }),
  );
}

/**
 * Save a file to disk, where the person says in the host's save dialog (inside their gesture) — a chat's or a working
 * copy's, as the call names it. Gated like opening it read-only — checked before the dialog shows. Cancelled is `false`,
 * not an error.
 */
type SaveSource = Awaited<ReturnType<typeof files.downloadSource>> | { name: string; ref: WorkspaceFileRef; page: DesktopFilePage; kind: 'pieces' }
  | { name: string; kind: 'bytes'; bytes: Uint8Array };

async function downloadSourceOf(page: DesktopFilePage, given: unknown): Promise<SaveSource> {
  const ref = fileRefOf(given);
  if (isChat(ref)) return await files.downloadSource(chatSurface(page), { ref });
  // A working copy's file, wherever it is, one piece after another. Here a file that is not there is said before the save dialog.
  await mayRead(page, ref, 'saving');
  if (!path.isAbsolute(pathOfRef(ref)) && !(await sessionElsewhere(ref)) && !(await folderElsewhere(ref))) await local.openTarget(await localFolder(page, ref), { ref });
  return { name: path.basename(pathOfRef(ref)), ref, page, kind: 'pieces' as const };
}

/** What a download under way reports, and what stops it. */
type Saving = { signal?: AbortSignal; saved?: (bytes: number, size: number) => void };
const stopped = () => new AppFileError('invalid', 'The download was stopped');

/** All of a working copy's file in one buffer, up to `max`: pieces kept until the end would hold it twice. */
async function wholeWorkingCopyFile(page: DesktopFilePage, ref: WorkspaceFileRef, max: number, signal: AbortSignal, heard: (done: number, size: number) => void): Promise<Uint8Array<ArrayBuffer>> {
  let whole = new Uint8Array(0);
  await readWorkingCopyVersion(page, ref, {
    signal,
    begin(size) {
      if (size > max) throw new AppFileError('too-large', `${pathOfRef(ref)} is ${size} bytes; at most ${FORWARD_MAX_BYTES} are forwarded at once`);
      whole = new Uint8Array(size);
    },
    piece(bytes, at, size) {
      whole.set(bytes, at - bytes.byteLength);
      heard(at, size);
    },
  });
  return whole;
}

/** A working copy's file on the disk, each piece as it comes: half of one, or pieces of two versions, are not left behind. */
async function savePieces(_leave: Keeping, page: DesktopFilePage, ref: WorkspaceFileRef, filePath: string, flag: 'w' | 'wx', saving: Saving = {}): Promise<void> {
  const out = await fs.open(filePath, flag);
  try {
    let told = 0;
    await readWorkingCopyVersion(page, ref, {
      ...(saving.signal ? { signal: saving.signal } : {}),
      async begin(size) {
        await out.truncate(0);
        if (told) saving.saved?.(-told, size);
        told = 0;
      },
      async piece(bytes, at, size) {
        await out.write(bytes, 0, bytes.byteLength, at - bytes.byteLength);
        told += bytes.byteLength;
        saving.saved?.(bytes.byteLength, size);
      },
    });
  } catch (error) {
    await out.close();
    await fs.rm(filePath, { force: true });
    throw error;
  }
  await out.close();
}

/** At most this many files in a folder saved at once: past it, said, never a list that goes on without end. */
const FOLDER_DOWNLOAD_MAX_FILES = 10_000;

/** A working copy's folder saved under `target`, wherever the working copy is: listed first (how much there is), then one piece at a time. */
async function saveFolder(leave: Keeping, page: DesktopFilePage, place: WorkspacePlace, folder: string, target: string, report: (done: number, total: number) => void, signal: AbortSignal): Promise<string[]> {
  const found: { id: string; in: string; name: string; size: number; link: boolean }[] = [];
  // What a link points at may be nowhere, or outside: it is not the folder's. Those are left out and said, never the reason the rest is lost.
  const skipped: string[] = [];
  const walk = async (from: string, to: string): Promise<void> => {
    if (signal.aborted) throw stopped();
    for (const entry of await listAppFiles(page, { place, folder: from })) {
      // A name that is a path here (another machine's `..\x`, `a\b`, `C:x`) is left out and said, never followed.
      if (!entryPath(to, entry.name)) { skipped.push(entry.id); continue; }
      // Each name is claimed as it is made, as everywhere a download names a file: two that become one name here (Windows:
      // `a:b` and `a_b`) are both kept, the later as 「 (2)」.
      if (entry.type === 'folder') {
        // Followed, a link to a folder above it never ends.
        if (entry.symlink) skipped.push(entry.id);
        else await walk(entry.id, await atFreeName(to, entry.name, (at) => fs.mkdir(at)));
        continue;
      }
      found.push({ id: entry.id, in: to, name: entry.name, size: entry.size ?? 0, link: !!entry.symlink });
      if (found.length > FOLDER_DOWNLOAD_MAX_FILES) throw new AppFileError('too-large', `More than ${FOLDER_DOWNLOAD_MAX_FILES} files in this folder`);
    }
  };
  try {
    await walk(folder, target);
    const total = found.reduce((sum, file) => sum + file.size, 0);
    let done = 0;
    for (const file of found) {
      try {
        await atFreeName(file.in, file.name, (at) => savePieces(leave, page, { workspace: place.workspace, id: file.id }, at, 'wx', { signal, saved: (bytes) => report(done += bytes, total) }));
      } catch (error) {
        if (!file.link || signal.aborted) throw error;
        skipped.push(file.id);
      }
    }
  } catch (error) {
    await fs.rm(target, { recursive: true, force: true });
    throw error;
  }
  return skipped;
}

const downloads = new Map<string, AbortController>();
const downloadKey = (page: DesktopFilePage, transferId: unknown) => `${page.pageId}/${String(transferId)}`;

/** Stops a `files.download` of this page's that is under way. */
export function stopAppFileDownload(page: DesktopFilePage, args: { transferId?: unknown }): void {
  downloads.get(downloadKey(page, args.transferId))?.abort();
}

/** `wx`: written only where nothing is yet, not even a link to elsewhere; that one call is what finds the name free (`EEXIST`). */
async function saveTo(leave: Keeping, source: SaveSource, filePath: string, flag: 'w' | 'wx', saving?: Saving): Promise<void> {
  await writeSaved(leave, source, filePath, flag, saving);
  await rememberSavedFile(filePath);
}

async function writeSaved(leave: Keeping, source: SaveSource, filePath: string, flag: 'w' | 'wx', saving?: Saving): Promise<void> {
  if (source.kind === 'text') return fs.writeFile(filePath, source.text, { encoding: 'utf8', flag });
  if (source.kind === 'bytes') return fs.writeFile(filePath, source.bytes, { flag });
  if (source.kind === 'pieces') return savePieces(leave, source.page, source.ref, filePath, flag, saving);
  // A chat's file is written beside and renamed into place: the name is claimed first, and given back if that fails.
  if (flag === 'wx') await (await fs.open(filePath, 'wx')).close();
  try {
    await writeFileHandle(source.file, filePath);
  } catch (error) {
    if (flag === 'wx') await fs.rm(filePath, { force: true });
    throw error;
  }
}

/**
 * `name` — a working copy's or a chat's, maybe from another machine — as one entry directly in `folder` on this one; `null`
 * when it is a path here instead: empty, `.`, `..`, a `/`, `\` or NUL in it, a drive in front (`C:x`, on this drive or
 * another), or anything else that resolves elsewhere. On Windows a `:` inside it becomes `_`.
 */
export function entryPath(folder: string, name: string, paths: path.PlatformPath = path): string | null {
  if (!name || name === '.' || name === '..' || /[\\/\u0000]/.test(name) || /^[A-Za-z]:/.test(name)) return null;
  // On Windows a `:` inside a name opens an NTFS stream of the file before it, never a file of that name: saved as `_`
  // (as a browser saves it). Only after the drive check above, so `C:x` cannot pass as `C_x`.
  const to = paths.resolve(folder, paths.sep === '\\' ? name.replaceAll(':', '_') : name);
  return paths.dirname(to) === paths.resolve(folder) ? to : null;
}

/**
 * `make` at `name` in `folder`, else at 「 (2)」, 「 (3)」… before its suffix (as the folder names a clash). `make` creates only
 * where nothing is yet, and is itself what finds a name taken (`EEXIST`), so a link left there is taken too, never followed.
 */
async function atFreeName(folder: string, name: string, make: (at: string) => Promise<unknown>): Promise<string> {
  const { name: stem, ext } = path.parse(name);
  for (let n = 1; ; n++) {
    const at = entryPath(folder, n === 1 ? name : `${stem} (${n})${ext}`);
    if (!at) throw new AppFileError('invalid', `"${name}" cannot be saved here: it is a path, not a file name`);
    try {
      await make(at);
      return at;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
}

/**
 * One file: where to save it, asked (`true` saved). Several (API 20): one folder asked for them all, each saved there under
 * its own name — how many were saved; `0` when the person cancelled.
 */
export async function downloadAppFile(page: DesktopFilePage, args: { ref?: unknown; refs?: unknown; folder?: unknown; transferId?: unknown }, owner: WebContents | null, report?: (transferId: string, done: number, total: number) => void, savedAt?: (filePath: string) => void): Promise<boolean | number | { skipped: string[] }> {
  const window = dialogWindowFor(owner ? BrowserWindow.fromWebContents(owner) : null);
  // A transfer the page follows: what stops it is kept for as long as it runs.
  const transferId = typeof args.transferId === 'string' ? args.transferId : null;
  const stop = new AbortController();
  const told = (done: number, total: number) => { if (transferId) report?.(transferId, done, total); };
  const following = async <T>(run: () => Promise<T>): Promise<T> => {
    const key = downloadKey(page, transferId);
    downloads.set(key, stop);
    try {
      return await run();
    } finally {
      downloads.delete(key);
    }
  };
  // Every write below goes out through the main window (@@@keeping), which records a chat's file. A working copy's is not one.
  const chatFiles = (source: SaveSource) => 'id' in source ? [{ ref: { item_id: source.id }, name: source.name, actor: source.actor }] : [];
  if (args.folder === true) {
    const ref = fileRefOf(args.ref);
    if (isChat(ref)) throw new AppFileError('invalid', "Only a working copy's folder is saved whole");
    await mayRead(page, ref, 'saving');
    let skipped: string[] = [];
    const kept = await keepInWindow([], async (leave) => {
      const options = { properties: ['openDirectory', 'createDirectory'] as Array<'openDirectory' | 'createDirectory'> };
      const picked = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
      const into = picked.canceled ? null : picked.filePaths[0];
      if (!into) return { saved: false };
      const target = await atFreeName(into, path.basename(pathOfRef(ref)), (at) => fs.mkdir(at));
      skipped = await following(() => saveFolder(leave, page, ref as WorkspacePlace, pathOfRef(ref), target, told, stop.signal));
      return { saved: true };
    });
    if (!kept.saved) return false;
    return skipped.length > 0 ? { skipped } : true;
  }
  if (Array.isArray(args.refs)) {
    const refs = args.refs;
    if (refs.length === 0) throw new AppFileError('invalid', 'files.download(files): give one file or more');
    let count = 0;
    // One tap is one person's: once another account is signed in, the files left are neither read nor saved.
    const by = (await signedIn())?.userId;
    await keepInWindow([], async () => {
      const options = { properties: ['openDirectory', 'createDirectory'] as Array<'openDirectory' | 'createDirectory'> };
      const picked = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
      const folder = picked.canceled ? null : picked.filePaths[0];
      if (!folder) return { saved: false };
      for (const ref of refs) {
        if ((await signedIn())?.userId !== by) break;
        const source = await downloadSourceOf(page, ref);
        const kept = await keepInWindow(chatFiles(source), async (leave) => {
          await atFreeName(folder, source.name, (at) => saveTo(leave, source, at, 'wx'));
          return { saved: true };
        });
        if (kept.saved) count++;
        else if (source.kind === 'file') await source.file.dispose();
      }
      return { saved: true };
    });
    return count;
  }
  const source = await downloadSourceOf(page, args.ref);
  let done = 0, target: string | null = null;
  const kept = await keepInWindow(chatFiles(source), async (leave) => {
    target = await saveAsked(window, source, (filePath) => following(() => saveTo(leave, source, filePath, 'w', { signal: stop.signal, saved: (bytes, size) => told(done += bytes, size) })));
    return { saved: !!target };
  });
  if (!kept.saved || !target) {
    // Refused before the dialog: nothing else gives the source back.
    if (source.kind === 'file') await source.file.dispose();
    return false;
  }
  savedAt?.(target);
  return true;
}

/**
 * One file where the person says, in the host's save dialog (inside their gesture); `null` = they cancelled. It opens in
 * Downloads, as a browser's does.
 */
async function saveAsked(window: BrowserWindow | null, source: SaveSource, write: (filePath: string) => Promise<void>): Promise<string | null> {
  const target = await askSaveTarget(window?.webContents ?? null, source.name);
  if (!target) { if (source.kind === 'file') await source.file.dispose(); return null; }
  await write(target);
  return target;
}

/**
 * Bytes the host window already holds (a chat attachment, a file preview, a session's output) saved to this computer: the
 * same save dialog and write as an App's `files.download`, the desktop's one way to save. `null` = the person cancelled.
 */
export async function saveBytesAs(leave: Keeping, owner: WebContents | null, name: string, bytes: Uint8Array): Promise<string | null> {
  const source = { name, kind: 'bytes' as const, bytes };
  return saveAsked(owner ? BrowserWindow.fromWebContents(owner) : null, source, (filePath) => saveTo(leave, source, filePath, 'w'));
}
