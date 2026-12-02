import { readDocumentText, ChatFolderReadError } from './chat-folder-text';
import { FILE_KEEPS, type FileKeep } from '@gugu/core/shared/fileStorage';
import { AttachmentsError, configuredEndpoint, placeAttachment, withUploadedAttachment } from '@gugu/core/cloud/attachmentsApi';
import { createGuguSupabaseClient } from '@gugu/core/cloud/supabase';
import type { PostgrestSingleResponse } from '@supabase/supabase-js';
import { coreLogger } from '@gugu/core/log';
import { isDeviceOnline } from '@gugu/core/shared/enums/deviceModels';
import { FILE_CHUNK_BYTES, FileReadRevokedError, MissingFileObjectError, fileBlob, isFileIntegrityError, isFileAccessRefusal, type FileHandle, type FileRevision, type ResolvedFile } from '@gugu/core/shared/fileResolver';
import { fetchInChunks } from '@gugu/core/shared/inChunks';
import { compareByName } from '@gugu/core/shared/ui/chatModels';
import { isRenderableImage, mimeTypeFromName } from '@gugu/core/shared/imageMime.mjs';
import { opensAsStoredText, workspaceFileText, workspaceUploadKind } from '@gugu/core/shared/workspaceUpload.mjs';
import type { ErrorDetail, ExtensionChat, ExtensionChatFolder } from './bridge-protocol';
import type { Grant, PageSync } from './file-sync-core';
import { createReadSnapshots, type ReadSnapshot } from './app-files-snapshots';
import {
  folderWorkspace,
  APP_FILE_MAX_BYTES,
  fileSuffixOf,
  fileTypeOf,
  folderOf,
  personId,
  savedFileName,
  typedFileName,
  type AppFileClaimant,
  type ChatListOptions,
  type AppFileChunk,
  type AppFileEntry,
  type AppFileRef,
  type AppFileSearch,
  type AppFileOpened,
  type AppFilePerson,
  type AppFileUpload,
  type AppFileVersion,
  type AppFileVersionContent,
  type AppForwardFilesDetail,
  type AppInChat,
  type ViewedImage,
  type AppShowMessageDetail,
  type ChatPeekFile,
  type WorkspacePlace,
  type SyncRevokeReason,
  type PreparedChatFile,
} from './app-runtime-protocol';
import { fileOpenersFor } from './file-openers';
import type { ExtensionManifest } from './manifest';
import { displayNameOf } from './file-openers';
import { readUserSettingsConfig, updateUserSettingsConfig, type VersionedSettingsTableClient } from '@gugu/core/cloud/userSettings';

/**
 * `gugu.files` as the host answers it: which file a page means, whether it may have it, and the
 * open file grant that follows (L3-runtime-interface.md §4, 真源原则 9). The desktop answers in main;
 * the phone in the outer gugu page — same code, the platform only supplies the account, the
 * capability check and the relay (`FilesPlatform`).
 *
 * The page names a file and the chat it is in (`AppFileRef`, 真源原则 13) — never "the chat the page sits in". Two
 * kinds of open file, and only two:
 * - the file the host handed this page (`ctx.file` — the person opened that file with this App): no capability,
 *   read-write;
 * - any other file of any chat: `files:write` for read-write, `files:read` for read-only. The same two words
 *   as for a session's working copy. The consent said so once, at install; nothing asks again per chat.
 *
 * Every read and write goes through the folder's one door, `workspace_*_as`, as whoever acts — the person themselves, or
 * the agent a program works for (`asAgent`): its membership decides, so a chat they are not in has no files and says
 * `not-found`, and what it makes is theirs.
 */

/** A refusal of `gugu.files`: `code` and `detail` are what an App branches on (bridge-protocol.ts `ErrorDetail`), the message is for people. */
/** Bytes that do not match their pinned sha256 reach no App: the read fails with the code, nothing of it delivered. */
const integrityRefusal = (error: unknown) => new AppFileError('failed', error instanceof Error ? `${error.message}: nothing of this file was read` : 'integrity_failed');

export class AppFileError extends Error {
  constructor(
    readonly code: 'denied' | 'invalid' | 'failed' | 'not-found' | 'ambiguous' | 'too-large' | 'content-changed' | 'name-taken' | 'unavailable' | 'stale-version',
    message: string,
    readonly detail?: ErrorDetail,
  ) {
    super(message);
  }
}
const UNANSWERED = 'unanswered';
/** The server never answered (offline, the request failed): unlike a refusal, this says nothing about the file or the chat. */
export const unanswered = (error: unknown) => error instanceof AppFileError && error.detail?.reason === UNANSWERED;
/**
 * A database call's error as an App sees it. Status 0 is no HTTP answer at all (offline, the request failed: `unanswered`);
 * anything with a status, a gateway's 5xx included, is the server's answer.
 */
export const dbFailure = ({ error, status }: { error: { message: string }; status: number }, code: AppFileError['code'] = 'failed') =>
  new AppFileError(code, error.message, status === 0 ? { reason: UNANSWERED } : undefined);

/** The one answer to what a page may do to a working copy's file: the one handed to it needs nothing, any other one of `capabilities`. */
export function requireHandedOr(handed: boolean, has: (capability: 'files:read' | 'files:write') => boolean, capabilities: readonly ('files:read' | 'files:write')[], what: string): void {
  if (handed || capabilities.some(has)) return;
  throw new AppFileError('denied', `Not permitted: ${what} a file other than the one this page was opened for needs ${capabilities.map((capability) => `"${capability}"`).join(' or ')}`);
}

/** Who is asking about files: the page, and the one chat file it may open without a capability. */
export interface FileSurface {
  /** The page's id with the relay: its webContents on the desktop, its frame on the phone. */
  pageId: number;
  extensionId: string;
  /** The chat file the host handed this page (`ctx.file`), if any: it needs no capability. */
  itemId: string | null;
  /**
   * 摩擦单 F16 An App's program opening the file one of this person's agents handed it: the agent (a uuid) it acts
   * as — the file is read as that agent (it must be in the group itself; the person may not be) and its sync rides the
   * relay's connection acting as the agent, so the service stamps what the program writes as the agent's.
   */
  asAgent?: string | null;
  /** A program's existing host-stamped call owns its cancellable read snapshots. */
  callId?: string;
  signal?: AbortSignal;
}

export interface FilesPlatform {
  /**
   * The shared project file publisher: kept on this device, `next` as the version after the one the edit started from.
   * Null when the ordinary uploader should decide.
   */
  publishFile?(chatId: string, file: AppFileUpload, parentId: string | null, actor: string, store?: () => Promise<ItemRow>,
    options?: { next?: { itemId: string; expectedAt?: string; expectedVersion?: number } }): Promise<ItemRow | null>;
  /** Delegates to the one file resolver; localOnly performs no cloud lookup or byte read. */
  /** `lastKnown`: the version the caller holds; this machine's bytes of it are read without asking (the resolver's). */
  resolveFile?(ref: ChatFileRef, actorId: string | null, options: { localOnly?: boolean; version?: number; signal?: AbortSignal; lastKnown?: FileRevision }): Promise<ResolvedFile | null>;
  /** A version of the file this account read on this machine (`version`, else the latest) whose bytes are still here: no network. */
  knownFile?(itemId: string, version?: number): Promise<FileRevision | null>;
  /** The server refused this account the file (`version`, else every version): it no longer opens offline (`knownFile`). */
  forgetFile?(itemId: string, version?: number): Promise<void>;
  /** The signed-in account; throw `AppFileError('failed', …)` when there is none. */
  account(): Promise<{ token: string; userId: string }>;
  hasCapability(extensionId: string, capability: 'files:read' | 'files:write'): boolean;
  sync: {
    ensureFor(asAgent: string | null): void;
    pageFor(pageId: number, extensionId: string): PageSync;
    grant(page: PageSync, grant: Grant): void;
    ungrant(pageId: number, docName: string): void;
    revoke(pageId: number, reason: SyncRevokeReason | null, docNames?: (grant: Grant) => boolean): void;
    /** Stored snapshots end with the same page/revocation lifecycle as collaborative files. */
    onPageRelease?(listener: (pageId: number, docNames?: (grant: Grant) => boolean) => void): () => void;
  };
  /**
   * Which App opens a file of this kind here, and by which claimed suffix (摩擦单 F39): the host knows what is
   * installed (desktop) or shipped (phone). Absent: no file says who opens it.
   */
  claimant?(typedName: string): Promise<{ suffix: string; app: AppFileClaimant; state: boolean } | null>;
  /**
   * These people's names and kinds (a file's creator, a chat's members, the page's own person), read where each host
   * reads identities: main with this token, the phone through the renderer's identity adapter (the IM architecture's one
   * reader). Someone with no row is left out.
   */
  identities(token: string, ids: readonly string[]): Promise<readonly AppIdentity[]>;
  /** A chat's members' faces by id, as `getContext().chat.members[].avatar` carries them (`lib/memberFaces.ts`). */
  faces(people: readonly { id: string; avatar: string | null }[]): Promise<Record<string, string>>;
  /** The file service over HTTP (`<supabase>/files`, or the local stack's): a document's text is read from it, as it is now. */
  filesUrl(): string;
  /** The host's log, for what went wrong without failing the call (bytes a refused replacement left in the bucket). */
  warn(message: string, data?: Record<string, unknown>): void;
}

/** A person or agent as `identities` answers: `name` null when the profile has none, `avatar` (their upload) too. */
export interface AppIdentity {
  id: string;
  name: string | null;
  avatar: string | null;
  kind: 'human' | 'agent';
}

type Identities = FilesPlatform['identities'];

/** A file beside a document its preview asked for: its bytes, a document's text, or the machine that keeps it is off. */
export type BesideDocument =
  | { kind: 'file'; file: FileHandle; contentType: string }
  | { kind: 'text'; text: string; contentType: string }
  | { kind: 'offline'; machine: string; deviceId: string };

/** `readAtPath`'s answer (#1927): the file and its text, or which of the three ways it is not there to read. */
export type PathText = { state: 'missing' | 'unprepared' | 'unavailable' }
  | { state: 'ready'; entry: AppFileEntry; content: string; truncated: boolean; totalSize: number; binary?: true; exact?: boolean };

/** What a download saves: bytes behind a short-lived signed URL, or a document's text. */
export type DownloadSource = { name: string; kind: 'file'; file: FileHandle } | { name: string; kind: 'text'; text: string };

interface ItemRow {
  metadata?: Record<string, unknown>;
  id: string;
  chat_id: string;
  kind: string;
  filename: string;
  content_type: string;
  size_bytes: number | null;
  created_at: string | null;
  updated_at: string | null;
  created_by: string | null;
  /** Read/replacement responses include the editor; a creation has no prior edit. */
  updated_by?: string | null;
  source_message_ids: string[] | null;
  pointer: string | null;
  version: number;
  epoch: number;
  /** 子文件夹 (gugu-supabase 20261016012659): the folder it is in, null at the top; a gugu-kept folder's role. */
  parent_id: string | null;
  system_role: string | null;
  /** Its path from the top, as every door answers it. */
  path: string;
  /**
   * `workspace_list_as` only (gugu-supabase #69): when its cloud copy is cleared (null: kept), and whether the reader
   * uploaded it — both null when it has no cloud copy.
   */
  expires_at?: string | null;
  is_mine?: boolean | null;
  /** `workspace_list_as` only: when the group's cloud copy was cleared at its expiry and no live copy replaced it. */
  copy_expired_at?: string | null;
  /** Whole-file availability across authorized sources; omitted by older services. */
  availability?: AppFileEntry['availability'];
  expired_at?: string | null;
  /** `workspace_list_as` only (gugu-supabase 20261112030000): how many items are directly in a folder; null for a file. */
  child_count?: number | string | null;
  /** `workspace_list_as` only: the device that keeps its current version, when that is not in the cloud. */
  host_device_id?: string | null;
}

/**
 * API 57 `among` for a file being opened (`groupFileOpener`, main's and the phone's): the chat's listing read while the
 * file itself is, when the asker named the chat — read again for the file's own chat when that is another (a topic's
 * folder is its source's). Only an image nothing claims pages; a listing that fails opens it alone, said in the log.
 */
export function viewedAmongOf(
  viewedAmong: (chatId: string, itemId: string, ids: readonly string[]) => Promise<ViewedImage[]>,
  args: { chatId?: string; itemId: string; among?: unknown },
): (target: { chatId: string; itemId: string }, choice: { kind: string }) => Promise<ViewedImage[]> {
  const ids = Array.isArray(args.among) ? args.among.map(String) : null;
  const early = ids && args.chatId !== undefined ? viewedAmong(String(args.chatId), String(args.itemId), ids) : null;
  early?.catch(() => undefined);
  return async (target, choice) => {
    if (!ids || choice.kind !== 'none') return [];
    try {
      return await (early && String(args.chatId) === target.chatId ? early : viewedAmong(target.chatId, target.itemId, ids));
    } catch (error) {
      coreLogger('app-files').warn({ itemId: target.itemId, error: String(error) }, 'The images shown with a file could not be read: it opens alone');
      return [];
    }
  };
}

/** A row `workspace_search` / `workspace_recent` answers (gugu-supabase 20261017002319): with its chat, and when opened. */
type FoundRow = ItemRow & { chat_name: string | null; chat_kind: string; opened_at?: string | null };

/** The private bucket group files live in (gugu-supabase 20260617090000_workspace_storage_bucket). */
const WORKSPACE_BUCKET = 'workspace';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A4 The messages a new chat file came from — what an entry's `sourceMessageIds` gives back, and what the folder draws
 * under the file (a tap shows the message): message ids, or none.
 */
export function sourceMessageIdsOf(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || !value.every((id: unknown) => typeof id === 'string' && UUID.test(id))) {
    throw new AppFileError('invalid', "sourceMessageIds takes message ids, as an entry's sourceMessageIds gives them");
  }
  return [...new Set(value as string[])];
}

/** A picked file's type by its name, where the picker does not say (a desktop path): the one table attachments use too. */
export function contentTypeOf(name: string): string {
  return mimeTypeFromName(name) ?? 'application/octet-stream';
}

export function tooLargeError(names: readonly string[]): AppFileError {
  return new AppFileError('too-large', `Over the ${APP_FILE_MAX_BYTES / 1024 / 1024} MB limit of a workspace file: ${names.join(', ')}`);
}

/**
 * What a chat file's `files.replace` replaces (10-13; gugu-dev#1865): the entry's `updatedAt` as it was read — the stamp of
 * its content then, an opaque string handed back as given — or, from an App written before the stamp, the entry's
 * `version`. One of them is needed: a replacement that does not know what it replaces is the one that wipes another's
 * change. `invalid` without either.
 */
export function replacedContentOf(options: { expectedUpdatedAt?: unknown; expectedVersion?: unknown }): { at?: string; version?: number } {
  const { expectedUpdatedAt: at, expectedVersion: version } = options;
  if (at !== undefined && at !== null && (typeof at !== 'string' || !at)) {
    throw new AppFileError('invalid', 'files.replace(file, content, { expectedUpdatedAt }) takes the updatedAt files.list or files.open gave, as given', { reason: 'expected-updated-at' });
  }
  if (version !== undefined && version !== null && (typeof version !== 'number' || !Number.isInteger(version))) {
    throw new AppFileError('invalid', 'files.replace(file, content, { expectedVersion }) takes the version files.list or files.open gave', { reason: 'expected-version' });
  }
  if (!at && (version === undefined || version === null)) {
    throw new AppFileError('invalid', 'files.replace(file, content, { expectedUpdatedAt }) needs what you started from: the entry\'s updatedAt, as files.list or files.open gave it', { reason: 'expected-updated-at' });
  }
  return { ...(at ? { at: at as string } : {}), ...(typeof version === 'number' ? { version } : {}) };
}

/** A replacement of content that changed after it was read: refused by the server, nothing written. `now`: its stamp now. */
export function replacedSinceError(name: string, now?: string | number, said?: string): AppFileError {
  // `said`: the server's own words for the refusal, kept: a conflict it reports for another cause still says which.
  return new AppFileError('content-changed', `${name} changed after it was read${now === undefined ? '' : ` (it is at ${now} now)`}: read it again and make your change on that${said ? ` (the server said: ${said})` : ''}`, { reason: 'replaced-since', name, ...(now === undefined ? {} : { now }) });
}

/** The files a tap opens with this App (their `claimedBy`), newest first: one opens straight away, several are listed. */
function filesOpenedBy(
  entries: readonly AppFileEntry[],
  extensionId: string
): Extract<AppInChat, { files: unknown }>['files'] {
  return entries
    .filter((entry) => entry.claimedBy?.id === extensionId)
    .sort((a, b) => (b.updatedAt ?? b.createdAt ?? '').localeCompare(a.updatedAt ?? a.createdAt ?? ''))
    .map((entry) => ({ itemId: entry.id, name: entry.name, displayName: entry.displayName }));
}

function chatClient(token: string) {
  return createGuguSupabaseClient({ schema: 'chat', headers: { Authorization: `Bearer ${token}` } });
}

function storageClient(token: string) {
  return createGuguSupabaseClient({ headers: { Authorization: `Bearer ${token}` } });
}

type Claimant = FilesPlatform['claimant'];

/** Authoritative status clears stale cloud-only expiry; unknown/missing fields retain the old response shape. */
function availabilityOf(row: { availability?: AppFileEntry['availability']; expired_at?: string | null }): Pick<AppFileEntry, 'availability' | 'expiredAt'> {
  if (!['available', 'expired', 'deleted', 'unavailable'].includes(row.availability ?? '')) return {};
  return { availability: row.availability, expiredAt: row.availability === 'expired' ? row.expired_at ?? null : null };
}

/** A row as an entry, before anyone is said to open it (claimEntry). */
function entryOf(row: ItemRow): AppFileEntry {
  const file = { name: row.filename, contentType: row.content_type };
  const folder = row.kind === 'folder';
  const availability = availabilityOf(row);
  const legacyExpiry = !availability.availability && !row.host_device_id ? row.copy_expired_at : null;
  return {
    id: row.id,
    chat: row.chat_id,
    metadata: row.metadata ?? {},
    name: row.filename,
    savedName: folder ? row.filename : savedFileName(file),
    contentType: row.content_type,
    type: fileTypeOf(row.kind, row.content_type),
    parentId: row.parent_id ?? null,
    path: row.path,
    systemRole: row.system_role === 'attachments' ? 'attachments' : null,
    suffix: folder ? '' : fileSuffixOf(file),
    displayName: row.filename,
    claimedBy: null,
    appState: false,
    size: row.size_bytes ?? null,
    version: row.version ?? null,
    createdAt: row.created_at ?? null,
    updatedAt: row.updated_at ?? null,
    createdBy: row.created_by
      ? { id: personId(row.created_by), name: row.created_by.slice(0, 8), kind: 'human' }
      : { id: '', name: '', kind: 'system' },
    updatedBy: row.updated_by
      ? { id: personId(row.updated_by), name: row.updated_by.slice(0, 8), kind: 'human' }
      : null,
    sourceMessageIds: row.source_message_ids ?? [],
    ...entryRetention(row, availability, legacyExpiry, folder),
    ...(folder && row.child_count != null ? { childCount: Number(row.child_count) } : {}),
  };
}

function entryRetention(
  row: ItemRow, availability: ReturnType<typeof availabilityOf>, legacyExpiry: ItemRow['copy_expired_at'], folder: boolean,
): Pick<AppFileEntry, 'keep' | 'availability' | 'expiredAt'> {
  return {
    ...('is_mine' in row ? { keep: typeof row.is_mine === 'boolean' ? { expiresAt: row.expires_at ?? null, mine: row.is_mine } : null } : {}),
    // A file its machine keeps opens from there (file_resolve_as answers it local), whatever became of a cloud copy.
    ...availability,
    ...(!folder && legacyExpiry ? { expiredAt: legacyExpiry } : {}),
  };
}

/** Resolve presentation only for an entry being used, not for a pending file-opening message. */
async function claimEntry(entry: AppFileEntry, claimant: Claimant): Promise<AppFileEntry> {
  if (!claimant || entry.type === 'folder') return entry;
  const claim = await claimant(typedFileName({ name: entry.name, contentType: entry.contentType }));
  return { ...entry, displayName: claim ? displayNameOf(entry.name, claim.suffix) : entry.name, claimedBy: claim?.app ?? null, appState: claim?.state === true };
}

/**
 * Who created or last edited each file, by name and kind, in one read. An author whose profile is gone (an erased
 * account) keeps a shortened id rather than a blank — the old panel's rule (#1709).
 */
async function peopleOf(token: string, entries: readonly AppFileEntry[], identities: Identities): Promise<Map<string, AppFilePerson>> {
  const ids = [...new Set(entries.flatMap((entry) => [entry.createdBy?.id, entry.updatedBy?.id]).filter((id): id is string => !!id).map((id) => id.replace(/^user:/, '')))];
  const people = new Map<string, AppFilePerson>();
  if (ids.length === 0) return people;
  for (const user of await identities(token, ids)) {
    people.set(personId(user.id), { id: personId(user.id), name: user.name || user.id.slice(0, 8), kind: user.kind });
  }
  return people;
}

/** Who is in a chat (摩擦单 F36), as `getContext().chat.members` and `gugu.chats.members` carry them. */
type ChatMember = { id: string; name: string; kind: 'human' | 'agent'; avatar?: string };

/**
 * One row of a chat's members changed, as `chat_members_changed` says it (`readMemberRosterRevision`); or `renamed`: a
 * person's name or face changed, as `agent_changed` says it (`readRenamedMembers`) — kept on their account, not on a
 * member row, so no `chat_members_changed` comes for it.
 */
export type MemberChange = { memberId: string | null; left: boolean; renamed?: boolean };

/**
 * Whether these changes moved who is in the chat — someone left, or an id not among `members` came (or one not known), or
 * one of `members` was renamed: only then are `getContext().chat.members` read again and pushed. Every update of a member
 * row sends one too — a read mark, a pin, mute, listen mode — and those change nobody: a 112-person group sent 224 in 38 s
 * (统筹 10-05, 画廊车道 §6); a rename of someone not in the chat changes nobody in it either. Not read yet (`null`): read.
 */
export function rosterMoved(members: readonly { id: string }[] | null, changes: readonly MemberChange[]): boolean {
  if (!members) return true;
  const ids = new Set(members.map((member) => member.id));
  return changes.some((change) => change.renamed
    ? !!change.memberId && ids.has(personId(change.memberId))
    : change.left || !change.memberId || !ids.has(personId(change.memberId)));
}

/**
 * Faces only for the chat's own members. Read through the door an agent's `message_members` takes (`list_member_ids`), as
 * whoever reads (`asUser`: an agent; null, the person): who may see a chat's members is judged there — the reader or the
 * person in it, or in the line a topic grew out of (gugu-supabase 20261016231621) — and nobody else has any.
 */
async function membersOfChat(token: string, chatId: string, platform: Pick<FilesPlatform, 'identities' | 'faces'>, asUser: string | null): Promise<ChatMember[]> {
  const { data, error, status }: PostgrestSingleResponse<unknown> = await chatClient(token).rpc('list_member_ids', { p_chat_id: chatId, p_as_user_id: asUser });
  if (error) throw dbFailure({ error, status });
  const ids = ((data as { user_id: string }[] | null) ?? []).map((row) => row.user_id);
  if (ids.length === 0) return [];
  const byId = new Map((await platform.identities(token, ids)).map((user) => [user.id, user]));
  const faces = await platform.faces(ids.map((id) => ({ id, avatar: byId.get(id)?.avatar ?? null })));
  // The rpc gives no order: by name, as MCP's message_members does (compareByName), so every read agrees.
  return ids.map((id) => {
    const user = byId.get(id);
    const face = faces[id];
    return { id: personId(id), name: user?.name || id.slice(0, 8), kind: user?.kind ?? 'human', ...(face ? { avatar: face } : {}) };
  }).sort(compareByName);
}

/**
 * Each private chat's other one, by the name they gave themselves (a private chat has no name of its own): `viewerId` is
 * who looks. Read with the person's token — a private chat of one of their agents is with them, so theirs to read too.
 */
async function peerNamesOf(token: string, dms: readonly string[], viewerId: string, identities: Identities): Promise<Map<string, string>> {
  const peers = new Map<string, string>();
  if (dms.length === 0) return peers;
  const members = await fetchInChunks(dms, async (chunk) => {
    const { data, error } = await chatClient(token).from('active_members').select('chat_id, user_id').in('chat_id', chunk);
    if (error) throw new AppFileError('failed', error.message);
    return (data as { chat_id: string; user_id: string }[] | null) ?? [];
  });
  const others = members.filter((member) => member.user_id !== viewerId);
  const names = new Map((await identities(token, others.map((member) => member.user_id))).map((user) => [user.id, user.name ?? '']));
  for (const member of others) peers.set(member.chat_id, names.get(member.user_id) ?? '');
  return peers;
}

/** A chat its reader is in, as `gugu.chats.list()` gives it: `getContext().chat`'s id, name and kind, and when it last spoke. */
export type AppChat = Pick<ExtensionChat, 'id' | 'name' | 'kind'> & { lastMessageAt: string | null };

/**
 * The chat a surface is drawn for, as `getContext().chat` carries it: its name and kind, and its group — a topic goes by
 * the group it grew out of, a private chat belongs to none (主人 10-05:「私聊也是得有面板的」). Read with the person's own
 * token. A private chat has no name of its own: it goes by the other one in it (`viewerId` is who looks), by the name
 * they gave themselves — never the viewer's remark for them, which is the viewer's own, not the App's. Null for a chat
 * with no workspace ('ai').
 */
/** What the account records of a project group's folders (identity.device_projects, the reader's own machines only). */
async function projectFoldersOfChat(token: string, viewerId: string, chatId: string): Promise<ExtensionChatFolder[]> {
  const identity = createGuguSupabaseClient({ schema: 'identity', headers: { Authorization: `Bearer ${token}` } });
  const { data, error, status } = await identity.from('device_projects').select('device_id, folders').eq('user_id', viewerId).eq('chat_id', chatId);
  if (error) throw dbFailure({ error, status });
  const rows = (data ?? []) as { device_id: string; folders: { workspace_id: string; kind: string; path: string }[] }[];
  if (!rows.length) return [];
  const machines = await identity.from('gugu_devices').select('device_id, label, hostname, status').in('device_id', rows.map((row) => row.device_id));
  if (machines.error) throw new AppFileError('failed', machines.error.message);
  const machineOf = new Map(((machines.data ?? []) as { device_id: string; label: string | null; hostname: string | null; status: string }[]).map((device) => [device.device_id, device]));
  return rows.flatMap((row) => {
    const machine = machineOf.get(row.device_id);
    return [...row.folders].sort((a, b) => Number(b.kind === 'root') - Number(a.kind === 'root')).map((folder) => ({
      workspace: folderWorkspace(row.device_id, folder.workspace_id),
      path: folder.path,
      machine: machine?.label || machine?.hostname || row.device_id,
      online: !!machine && isDeviceOnline(machine.status as Parameters<typeof isDeviceOnline>[0]),
    }));
  });
}

/**
 * One project folder on one of the reader's machines, as the account records it (the same rows as above): the project it
 * is in there and its path there (that machine's own path). Null when the account no longer records it.
 */
export async function recordedProjectFolder(token: string, viewerId: string, folder: { deviceId: string; workspaceId: string }): Promise<{ projectId: string; path: string } | null> {
  const identity = createGuguSupabaseClient({ schema: 'identity', headers: { Authorization: `Bearer ${token}` } });
  const { data, error } = await identity.from('device_projects').select('local_project_id, folders').eq('user_id', viewerId).eq('device_id', folder.deviceId);
  if (error) throw new AppFileError('failed', error.message);
  for (const row of (data ?? []) as { local_project_id: string; folders: { workspace_id: string; path: string }[] }[]) {
    const found = row.folders.find((each) => each.workspace_id === folder.workspaceId);
    if (found) return { projectId: row.local_project_id, path: found.path };
  }
  return null;
}

export async function extensionChatOf(
  token: string,
  chatId: string,
  viewerId: string,
  platform: Pick<FilesPlatform, 'identities'>,
): Promise<ExtensionChat | null> {
  const read = async (id: string) => {
    const { data, error, status } = await chatClient(token).from('chats').select('id, kind, name, source_chat_id').eq('id', id).maybeSingle();
    if (error) throw dbFailure({ error, status });
    return data as { id: string; kind: string; name: string | null; source_chat_id: string | null } | null;
  };
  let row = await read(chatId);
  if (!row) throw new AppFileError('not-found', 'This chat could not be read');
  if (row.kind === 'topic') row = row.source_chat_id ? await read(row.source_chat_id) : null;
  if (!row) throw new AppFileError('not-found', 'This chat could not be read');
  if (row.kind === 'group') {
    // A chat whose folders cannot be read now is still that chat: its own files must not go with them.
    const folders = await projectFoldersOfChat(token, viewerId, row.id).catch((error: unknown) => {
      coreLogger('app-files').warn({ chatId: row.id, error: error instanceof Error ? error.message : String(error) }, 'The folders of a project group could not be read');
      return [];
    });
    return { id: row.id, name: row.name ?? '', kind: 'group', groupId: row.id, ...(folders.length ? { folders } : {}) };
  }
  if (row.kind === 'dm') {
    const { data, error, status } = await chatClient(token).from('active_members').select('user_id').eq('chat_id', row.id);
    if (error) throw dbFailure({ error, status });
    const other = ((data as { user_id: string }[] | null) ?? []).map((member) => member.user_id).find((id) => id !== viewerId);
    const [peer] = other ? await platform.identities(token, [other]) : [];
    return { id: row.id, name: peer?.name ?? '', kind: 'dm', groupId: null };
  }
  return null;
}

/**
 * Rows as entries, as `actor` (the person, or the agent a program works for) has them: who made each, in one read. Whether
 * `actor` may delete one is asked for that one as its menu opens (`canDelete`), never for a whole list.
 */
async function entriesOf(token: string, rows: readonly ItemRow[], platform: Pick<FilesPlatform, 'claimant' | 'identities'>, actor: string): Promise<AppFileEntry[]> {
  return entryDetails(token, await Promise.all(rows.map((row) => claimEntry(entryOf(row), platform.claimant))), platform.identities, actor);
}

/** A chat's files as its folder lists them: entries, and which machine keeps each one that stays on a machine. */
async function listedEntriesOf(token: string, rows: readonly ItemRow[], platform: Pick<FilesPlatform, 'claimant' | 'identities'>, actor: string): Promise<AppFileEntry[]> {
  const [entries, storedOn] = await Promise.all([entriesOf(token, rows, platform, actor), storedOnOf(token, rows, platform.identities, actor)]);
  return entries.map((entry) => (storedOn.has(entry.id) ? { ...entry, storedOn: storedOn.get(entry.id)! } : entry));
}

/**
 * The machine that keeps each file kept on one: the device that sent its current version. The list names it
 * (`workspace_list_as`.host_device_id, from file_device_revisions — the one record `file_resolve_as` calls a file local by);
 * a file it names none for has no machine to ask about. A row read on its own (`itemById`, a file that changed) has no such
 * column: with no cloud copy, that file is asked about. One read per machine (`file_resolve_as`: its name, its owner and
 * whether it is online, for any reader), whatever the number of its files.
 */
async function storedOnOf(token: string, rows: readonly ItemRow[], identities: Identities, actor: string): Promise<Map<string, NonNullable<AppFileEntry['storedOn']>>> {
  const local = rows.filter((row) => row.kind === 'file' && (row.host_device_id || (row.host_device_id === undefined && !row.pointer)));
  const asked = new Map<string, ItemRow>();
  const keyOf = (row: ItemRow) => (row.host_device_id ? `device:${row.host_device_id}` : `item:${row.id}`);
  for (const row of local) asked.set(keyOf(row), row);
  const holders = new Map<string, { host_device_id: string; host_account_id: string; host_label?: string | null; host_online?: boolean }>();
  await Promise.all([...asked].map(async ([key, row]) => {
    const { data, error }: PostgrestSingleResponse<unknown> = await chatClient(token).rpc('file_resolve_as', { p_ref: { item_id: row.id }, p_as: actor });
    if (error) throw new AppFileError(codeOf(error), error.message);
    const resolved = data as { status?: string; source?: string; host_device_id?: unknown; host_account_id?: unknown; host_label?: string | null; host_online?: boolean } | null;
    if (resolved?.source !== 'local' || typeof resolved.host_device_id !== 'string' || typeof resolved.host_account_id !== 'string') return;
    holders.set(key, resolved as { host_device_id: string; host_account_id: string; host_label?: string | null; host_online?: boolean });
  }));
  const accounts = [...new Set([...holders.values()].map((holder) => holder.host_account_id))];
  const owners = new Map((accounts.length ? await identities(token, accounts) : []).map((person) => [personId(person.id), person]));
  const found = new Map<string, NonNullable<AppFileEntry['storedOn']>>();
  for (const row of local) {
    const holder = holders.get(keyOf(row));
    if (!holder) continue;
    found.set(row.id, { machine: holder.host_label ?? null, owner: owners.get(personId(holder.host_account_id))?.name ?? holder.host_account_id.slice(0, 8),
      mine: personId(holder.host_account_id) === personId(actor), ...(typeof holder.host_online === 'boolean' ? { online: holder.host_online } : {}) });
  }
  return found;
}

async function entryDetails(token: string, entries: readonly AppFileEntry[], identities: Identities, _actor: string): Promise<AppFileEntry[]> {
  if (entries.length === 0) return [];
  const people = await peopleOf(token, entries, identities);
  return entries.map(({ detailsPending: _pending, ...entry }) => ({
    ...entry,
    createdBy: entry.createdBy ? people.get(entry.createdBy.id) ?? entry.createdBy : null,
    updatedBy: entry.updatedBy ? people.get(entry.updatedBy.id) ?? entry.updatedBy : null,
  }));
}

/** Rows a `workspace_list_as` answer holds at most: the gateway's own cap (db-max-rows) is a page, never the whole list. */
export const LIST_PAGE = 1000;

/**
 * Every row a `workspace_list_as` read names, page by page until its `total`: one answer stops at the gateway's row cap,
 * and a list cut there was shown as the whole folder (a 1416-item chat missed its oldest 416, folders among them). The
 * first page says the total, so the rest are asked at once (a 7,800-item chat was eight reads one after another).
 */
async function listedRows(token: string, args: Record<string, unknown>): Promise<ItemRow[]> {
  const page = (offset: number) => agentRows(token, 'workspace_list_as', { ...args, p_offset: offset, p_limit: LIST_PAGE });
  const totalOf = (rows: readonly ItemRow[]) => {
    const said = (rows[0] as { total?: unknown } | undefined)?.total;
    return typeof said === 'number' || (typeof said === 'string' && said !== '') ? Number(said) : NaN;
  };
  const raised = (total: number, rows: readonly ItemRow[]) => {
    const said = totalOf(rows);
    return Number.isFinite(said) && !(said <= total) ? said : total;
  };
  let last = await page(0);
  const rows = [...last];
  // The largest total a page said: files added while the pages are read raise it.
  let total = totalOf(last);
  if (Number.isFinite(total) && last.length > 0 && last.length < total) {
    const step = last.length;
    const offsets: number[] = [];
    for (let offset = step; offset < total; offset += step) offsets.push(offset);
    for (const more of await Promise.all(offsets.map(page))) {
      rows.push(...more);
      total = raised(total, more);
      last = more;
    }
  }
  // One page at a time from where the rows end, as before: a page that said no total, or files added meanwhile.
  while (last.length > 0 && (Number.isFinite(total) ? rows.length < total : last.length === LIST_PAGE)) {
    last = await page(rows.length);
    rows.push(...last);
    total = raised(total, last);
  }
  // A file added between two pages moves the last row of one onto the next.
  return [...new Map(rows.map((row) => [row.id, row])).values()];
}

/** Every row of a chat, newest first, as `actor` (the person, or the agent a program works for) sees them. */
function rowsOfChat(token: string, chatId: string, actor: string): Promise<ItemRow[]> {
  return listedRows(token, { p_chat_id: chatId, p_as_user_id: actor });
}

/** The folder's codes (子文件夹, gugu-supabase 20261016012659): its refusals carry one in `hint`, its message is for people. */
const FOLDER_CODES: Readonly<Record<string, AppFileError['code']>> = {
  workspace_name_taken: 'name-taken',
  workspace_system_folder: 'denied',
  workspace_folder_not_yours: 'denied',
  workspace_item_not_yours: 'denied',
  workspace_folder_not_found: 'not-found',
  workspace_not_a_folder: 'invalid',
  workspace_bad_parent: 'invalid',
  workspace_too_deep: 'invalid',
  workspace_bad_kind: 'invalid',
  workspace_folder_not_empty: 'invalid',
  workspace_mkdir: 'invalid',
  workspace_move: 'invalid',
  workspace_document_type: 'invalid',
  workspace_not_member: 'denied',
  workspace_item_not_found: 'not-found',
  workspace_no_version: 'not-found',
  workspace_version_conflict: 'content-changed',
  // How long a cloud copy is kept (gugu-supabase #68 `file_storage_mark_as`): someone else's upload; no cloud copy.
  file_transfer_denied: 'denied',
  file_transfer_invalid: 'invalid',
};

/**
 * What a door's refusal was, in the codes an App branches on: every door says its code in `hint` (its message is a
 * sentence for people, which already-shipped clients read as it is).
 */
function codeOf(error: { message: string; hint?: string | null }): AppFileError['code'] {
  return (error.hint ? FOLDER_CODES[error.hint] : undefined) ?? 'failed';
}

/**
 * What attachments/* said a refusal was, in the codes an App branches on. A folder's own refusal comes through as the
 * database's hint (gugu-supabase: the function passes `workspace_*` on), read as every door's is (`FOLDER_CODES`); the
 * function's own codes after that. An upload it no longer has is this side's failure, not a file that is not there.
 */
const ATTACHMENTS_CODES: Readonly<Record<string, AppFileError['code']>> = {
  denied: 'denied',
  invalid: 'invalid',
  too_large: 'too-large',
};

/** The code a refusal keeps on its way out: the door's own, or what attachments/* said; anything else failed. */
function refusalCode(error: unknown): AppFileError['code'] {
  if (error instanceof AppFileError) return error.code;
  if (error instanceof AttachmentsError) return FOLDER_CODES[error.code] ?? ATTACHMENTS_CODES[error.code] ?? 'failed';
  return 'failed';
}

/** A folder is listed and entered, never opened or saved: said, with where to look instead. */
function notAFile(row: ItemRow): AppFileError {
  return new AppFileError('invalid', `${row.filename} is a folder: what is in it is listed with files.list({ chat, folder })`, { reason: 'folder' });
}

/** A file of a chat, as a call names it: by its item id (its chat checked when given), or by its name in a chat. */
export type ChatFileRef = Exclude<AppFileRef, WorkspacePlace>;

/** One row by its id, as `actor` sees it: not there and not theirs read the same (null). */

async function itemById(token: string, itemId: string, actor: string): Promise<ItemRow | null> {
  if (!UUID.test(itemId)) return null;
  // This reader uses metadata only. The live document is read by file sync, never from inline_text.
  const columns = 'id,chat_id,kind,filename,content_type,size_bytes,pointer,source_message_ids,created_by,updated_by,version,created_at,updated_at,epoch,parent_id,system_role,path,metadata';
  const read = (fields: string) => chatClient(token).rpc('workspace_get_as', { p_item_id: itemId, p_as_user_id: actor }).select(fields);
  let { data, error, status } = await read(`${columns},availability,expired_at`);
  // Rolling deployments: retry metadata only when the older RPC lacks these two new columns. Never retry a denial.
  if (error && ['42703', 'PGRST204'].includes(error.code) && /availability|expired_at/.test(error.message)) {
    ({ data, error, status } = await read(columns));
  }
  if (error) {
    if (codeOf(error) === 'not-found') return null;
    throw dbFailure({ error, status }, codeOf(error));
  }
  return ((Array.isArray(data) ? data[0] : data) as unknown as ItemRow | undefined) ?? null;
}

/**
 * A file read by its id as its folder lists it: with how long its cloud copy is kept and the machine that keeps it
 * (`workspace_list_as` only), so a page that hears it changed need not read its whole list again for that. Read by its
 * name in its folder; one the list does not name (renamed or moved meanwhile, a folder) stays as it was read.
 */
async function asListed(token: string, row: ItemRow, actor: string): Promise<ItemRow> {
  if (row.kind === 'folder') return row;
  const found = await agentRows(token, 'workspace_list_as', { p_chat_id: row.chat_id, p_as_user_id: actor, p_folder: row.parent_id ?? '', p_name: row.filename, p_exact: true })
    .catch(() => []);
  const listed = found.find((one) => one.id === row.id);
  // A list that does not say which machine holds it (undefined) leaves that to be resolved, as the row from get does.
  return listed ? { ...row, expires_at: listed.expires_at ?? null, is_mine: listed.is_mine ?? null, copy_expired_at: listed.copy_expired_at ?? null, availability: listed.availability, expired_at: listed.expired_at, host_device_id: listed.host_device_id } : row;
}

/**
 * A file by its path from the top of the chat's folder (子文件夹; a name alone is at the top), found by the database — the
 * person's as an agent's: `workspace_list_as` reads the folders on the way (`workspace_folder_for`: names as it keeps them,
 * 「附件」 at the top by its role) and matches the last part to the names it stored, by its own rule (`p_exact`: an NFD name
 * from macOS, an emoji, an invisible character), so a path means one thing whoever asks. `actor` = the agent, or the person
 * themselves. The rows it lists carry no epoch, so each is read again by its id.
 */
async function itemsByPath(token: string, chatId: string, path: string, actor: string): Promise<ItemRow[]> {
  const parts = path.split('/').map((part) => part.trim()).filter(Boolean);
  const named = parts.pop();
  if (named === undefined) return [];
  const found = await agentRows(token, 'workspace_list_as', { p_chat_id: chatId, p_as_user_id: actor, p_name: named, p_folder: parts.join('/'), p_exact: true }).catch(
    (error: unknown) => {
      if (error instanceof AppFileError && error.code === 'not-found') return [];
      throw error;
    },
  );
  return (await Promise.all(found.map((row) => itemById(token, row.id, actor)))).filter((row): row is ItemRow => row !== null);
}

/**
 * An upload the database renamed (子文件夹: a name its folder already had, case not counted, gets 「 (n)」): the file of
 * that folder whose name it was picked with — the database's to say (`workspace_clash_as`: the name picked, stored by its
 * own rule, as the folder keeps names apart); null when it kept its name. `actor` = the agent, or the person themselves.
 */
async function clashOf(token: string, row: ItemRow, picked: string, actor: string, warn: FilesPlatform['warn']): Promise<string | null> {
  // The files are in by now: a clash the database could not say (the row deleted before it was asked, the network) is no
  // clash — said in the host's log, and the upload stands.
  try {
    const { data, error }: PostgrestSingleResponse<unknown> = await chatClient(token).rpc('workspace_clash_as', { p_item_id: row.id, p_as_user_id: actor, p_picked: picked });
    if (error) throw new Error(error.message);
    return typeof data === 'string' ? data : null;
  } catch (error) {
    warn('an upload could not be told which file it clashed with: nothing is asked', { item: row.id, error: error instanceof Error ? error.message : String(error) });
    return null;
  }
}

/** A topic names its source's resources. Read as the actor, even when its owner is not in that chat. */
export async function resourceChatIdOf(token: string, chatId: string, actor: string): Promise<string> {
  const { data, error }: PostgrestSingleResponse<unknown> = await chatClient(token).rpc('chat_facts', { p_chat_id: chatId, p_as_user_id: actor });
  if (error) throw new AppFileError('failed', error.message);
  const row = (Array.isArray(data) ? data[0] : data) as { id: string; kind: string; source_chat_id: string | null } | null;
  if (!row) throw new AppFileError('not-found', 'This chat could not be read');
  if (row.kind !== 'topic') return row.id;
  if (row.source_chat_id) return row.source_chat_id;
  throw new AppFileError('invalid', 'This topic has no source chat');
}

/** Resolve `ref` in the resource container it names. Not-there and not-yours read the same. */
async function resolve(surface: FileSurface, account: { token: string; userId: string }, ref: ChatFileRef): Promise<{ row: ItemRow; handedOver: boolean }> {
  const { token } = account;
  const actor = surface.asAgent ?? account.userId;
  if ('id' in ref) {
    const row = await itemById(token, ref.id, actor);
    if (!row) throw new AppFileError('not-found', 'No such file in a chat you are in');
    // Both said, and they disagree: the call is wrong, said where — the person can read the file, so naming its chat tells nothing new.
    if (ref.chat !== undefined && row.chat_id !== ref.chat && row.chat_id !== await resourceChatIdOf(token, ref.chat, actor)) {
      throw new AppFileError('invalid', `File ${ref.id} is in chat ${row.chat_id}, not ${ref.chat}: pass the entry or ctx.file as it is`);
    }
    return { row, handedOver: row.id === surface.itemId };
  }
  const rows = await itemsByPath(token, ref.chat, ref.name, actor);
  if (rows.length === 0) throw new AppFileError('not-found', `No file named ${JSON.stringify(ref.name)} in that chat`);
  if (rows.length > 1) {
    throw new AppFileError('ambiguous', `${rows.length} files are named ${JSON.stringify(ref.name)}; pass an entry from gugu.files.list({ chat }) instead`);
  }
  return { row: rows[0]!, handedOver: rows[0]!.id === surface.itemId };
}

/** A live text file: what `files.create` makes, and what an upload of a text file becomes (F19). A name another file of
 * that folder has gets 「 (n)」 from the database (子文件夹). Its format is its name: the database takes the content type
 * from the name's suffix and refuses a name without a text one (`workspace_document_type`), for every door alike. */
function insertDocument(
  token: string,
  doc: { chatId: string; name: string; content: string; sourceMessageIds: readonly string[]; parentId: string | null },
  actor: string,
): Promise<ItemRow> {
  return agentRow(token, 'workspace_create_document_as', { p_chat_id: doc.chatId, p_as_user_id: actor, p_title: doc.name,
    p_content: doc.content, p_source_message_ids: doc.sourceMessageIds, p_folder: doc.parentId });
}

/**
 * The file at `name` in `folder` (a path, or the top), made by `make` when it is not there. Two making it at once: the folder
 * names the later one apart (「 (2)」), which goes again, and both answer the first.
 */
async function madeOnce(token: string, chatId: string, folder: string | undefined, name: string, actor: string, make: () => Promise<ItemRow>): Promise<ItemRow> {
  const first = async () => (await itemsByPath(token, chatId, folder ? `${folder}/${name}` : name, actor)).find((row) => row.kind !== 'folder');
  const found = await first();
  if (found) return found;
  const made = await make();
  if (made.filename === name) return made;
  await agentRows(token, 'workspace_delete_as', { p_item_id: made.id, p_as_user_id: actor });
  const row = await first();
  if (!row) throw new AppFileError('failed', `${name} was made as ${made.filename}, and the one it gave way to is gone`);
  return row;
}

/**
 * The folder a new file goes in, by its id (子文件夹): made all the way down when it is not there, through the door — as the
 * person, or the agent a program works for. Not given, '' or '/': the top.
 */
async function folderIdFor(token: string, chatId: string, folder: string | undefined, actor: string): Promise<string | null> {
  if (!folder || folder === '/') return null;
  return (await agentRow(token, 'workspace_mkdir_as', { p_chat_id: chatId, p_as_user_id: actor, p_path: folder })).id;
}

/**
 * The folder's one door (`workspace_*_as`, #6492), as the person or the agent a program acts for: whoever acts, their own
 * membership decides, and what they make is their own — the door the agent's own tools take too.
 */
async function agentRows(token: string, name: string, args: Record<string, unknown>): Promise<ItemRow[]> {
  const { data, error }: PostgrestSingleResponse<unknown> = await chatClient(token).rpc(name, args);
  // Its doors say not-a-member and not-found in one sentence each, on purpose (a chat it is not in is not there); the
  // folder's (子文件夹, gugu-supabase 20261016012659) say their code in hint — deleting what someone else made among them.
  if (error) throw new AppFileError(codeOf(error), error.message);
  return (Array.isArray(data) ? data : data ? [data] : []) as ItemRow[];
}

async function agentRow(token: string, name: string, args: Record<string, unknown>): Promise<ItemRow> {
  const [row] = await agentRows(token, name, args);
  if (!row) throw new AppFileError('failed', `${name} answered with no file`);
  return row;
}

/** The bytes a stored file's history keeps (G1), as `actor` reads it. */
async function versionPointers(token: string, row: ItemRow, actor: string): Promise<string[]> {
  const kept = await agentRows(token, 'workspace_versions_as', { p_item_id: row.id, p_as_user_id: actor });
  return kept.flatMap((version) => (version.pointer ? [version.pointer] : []));
}


type AppFileRuntime = {
  platform: FilesPlatform;
  readSnapshots: ReturnType<typeof createReadSnapshots>;
  selfNames: Map<string, string>;
};

export function createAppFiles(platform: FilesPlatform) {
  const readSnapshots = createReadSnapshots(platform);
  platform.sync.onPageRelease?.(readSnapshots.releasePage);
  const runtime: AppFileRuntime = { platform, readSnapshots, selfNames: new Map() };
  return {
    open: openAppFile.bind(null, runtime),
    self: appFileCurrentReader.bind(null, runtime),
    read: readAppFileRange.bind(null, runtime),
    mayName: assertAppMayNameFile.bind(null, runtime),
    payloadMetadata: appFilePayloadMetadata.bind(null, runtime),
    readHandleCount: appFileReadHandleCount.bind(null, runtime),
    resourceChat: appFileResourceChat.bind(null, runtime),
    reopen: reopenAppFile.bind(null, runtime),
    close: closeAppFile.bind(null, runtime),
    chatOf: appFileChatOf.bind(null, runtime),
    groupFiles: listAppGroupFiles.bind(null, runtime),
    viewPreferences: appFileViewPreferences.bind(null, runtime),
    search: searchAppFiles.bind(null, runtime),
    recent: recentAppFiles.bind(null, runtime),
    groupEntries: readAppGroupEntries.bind(null, runtime),
    groupChange: readAppGroupChange.bind(null, runtime),
    groupFile: readAppGroupFile.bind(null, runtime),
    viewedAmong: appFileImagesAmong.bind(null, runtime),
    appInChat(chatId: string, manifest: ExtensionManifest | undefined): Promise<AppInChat> {
      return openAppInChat.call(this, runtime, chatId, manifest);
    },
    create: createAppFile.bind(null, runtime),
    mkdir: makeAppFileFolder.bind(null, runtime),
    move: moveAppFile.bind(null, runtime),
    keep: setAppFileRetention.bind(null, runtime),
    rename: renameAppFile.bind(null, runtime),
    remove: removeAppFile.bind(null, runtime),
    canDelete: appFilesCanDelete.bind(null, runtime),
    versions: listAppFileVersions.bind(null, runtime),
    readVersion: readAppFileVersion.bind(null, runtime),
    replace: replaceAppFile.bind(null, runtime),
    upload: uploadAppFiles.bind(null, runtime),
    documentPlace: appFileDocumentPlace.bind(null, runtime),
    besideDocument: readBesideAppDocument.bind(null, runtime),
    readAtPath: readAppFileAtPath.bind(null, runtime),
    downloadSource: appFileDownloadSource.bind(null, runtime),
    members: appFileChatMembers.bind(null, runtime),
    chats: appFileChats.bind(null, runtime),
    chat: appFileChat.bind(null, runtime),
    openTarget: appFileOpenTarget.bind(null, runtime),
    forwardTargets: appFileForwardTargets.bind(null, runtime),
    messageToShow: appFileMessageToShow.bind(null, runtime),
  };
}

function staleAppFileVersion() {
  return new AppFileError('stale-version', 'This version of the file is no longer available.');
}

async function localAppFileRevision(runtime: AppFileRuntime, itemId: string) {
  const { platform } = runtime;
  const local = await platform.resolveFile?.({ id: itemId }, null, { localOnly: true });
  if (local?.status !== 'ready') return null;
  try { return local.revision; } finally { await local.dispose(); }
}

async function resolveAppFileHandle(runtime: AppFileRuntime, surface: FileSurface, ref: ChatFileRef, version?: number, localOnly = false, lastKnown?: FileRevision): Promise<FileHandle | null> {
  const { platform } = runtime;
  const file = await platform.resolveFile?.(ref, surface.asAgent ?? null, { version, localOnly, ...(surface.signal ? { signal: surface.signal } : {}), ...(lastKnown ? { lastKnown } : {}) });
  if (!file && localOnly) return null;
  if (!file) throw new AppFileError('failed', 'Verified file resolver is not installed');
  if (file.status !== 'ready') throw new AppFileError('not-found', `The file has no bytes${version === undefined ? '' : ` for version ${version}`}`);
  if (file.revision.item_id !== surface.itemId && !platform.hasCapability(surface.extensionId, 'files:read') && !platform.hasCapability(surface.extensionId, 'files:write')) {
    await file.dispose(); throw new AppFileError('denied', 'Opening or saving this file needs "files:read" or "files:write"');
  }
  return file;
}

async function openLocalAppFile(runtime: AppFileRuntime, surface: FileSurface, ref: ChatFileRef, version: number) {
  const { platform, selfNames } = runtime;
  const file = await resolveAppFileHandle(runtime, surface, ref, version, true);
  if (!file) return null;
  const r = file.revision, metadata = r.workspace;
  if (!metadata || !r.item_id || !r.chat_id || !r.version) { await file.dispose(); throw new AppFileError('failed', 'Local file publication metadata is unavailable'); }
  if (ref.chat !== undefined && ref.chat !== r.chat_id) { await file.dispose(); throw new AppFileError('invalid', 'The file is in another chat'); }
  return { file, entry: await claimEntry(entryOf(itemRowOfRevision(r)), platform.claimant), self: { userId: personId(file.reader.actorId), name: selfNames.get(file.reader.actorId) ?? '' } };
}

/** A stored file's row as a version this device has says it: its own published record (`workspace`), or one read here. */
function itemRowOfRevision(r: FileRevision): ItemRow {
  return ({ path: r.file_name, parent_id: null, created_at: null, updated_at: null, created_by: null, source_message_ids: [],
  ...r.workspace, id: r.item_id!, chat_id: r.chat_id!, filename: r.file_name, content_type: r.content_type, size_bytes: r.size_bytes, version: r.version!,
  kind: 'file', epoch: 0, pointer: null, system_role: null });
}

/** A file at a version named (a message's attachment, a `?v=` link): those stored bytes, whatever the file is now (gugu-dev#1865). */
function itemRowAtVersion(row: ItemRow, r: FileRevision): ItemRow {
  return ({ ...row, kind: 'file', version: r.version!, size_bytes: r.size_bytes, epoch: 0, pointer: null });
}

async function appFileBytes(file: FileHandle) {
  return (await fileBlob(file)).arrayBuffer();
}

async function openStoredAppFile(runtime: AppFileRuntime, surface: FileSurface, entry: AppFileEntry, access: Grant['access'], self: AppFileOpened['self'], local?: FileHandle): Promise<AppFileOpened> {
  const { snapshot } = runtime.readSnapshots;
  const text = opensAsStoredText(entry.name, entry.contentType, entry.size)
  // Without a pinned version there is no one read to hold: the text is read as it is now.
  if (text && entry.version === null) return { entry, docName: '', access, self, bytes: await appFileBytes(local ?? (await resolveAppFileHandle(runtime, surface, { id: entry.id }))!) };
  if (entry.version === null) { await local?.dispose(); throw staleAppFileVersion(); }
  if (text) {
    // Text is handed over whole, from the same held read the chunked branch reads from.
    const { size } = await readAppFileRange(runtime, surface, { ref: { id: entry.id, version: entry.version }, offset: 0, length: 0 }, local)
    const whole = new Uint8Array(size)
    for (let at = 0; at < size; at += FILE_CHUNK_BYTES) whole.set((await readAppFileRange(runtime, surface, { ref: { id: entry.id, version: entry.version }, offset: at, length: Math.min(FILE_CHUNK_BYTES, size - at) })).data, at)
    return { entry, docName: '', access, self, bytes: whole.buffer }
  }
  const file = local ?? (await resolveAppFileHandle(runtime, surface, { id: entry.id }, entry.version))!;
  if (file.revision.version !== entry.version) { await file.dispose(); throw staleAppFileVersion(); }
  let held: ReadSnapshot;
  try { held = snapshot(surface, entry.id, entry.version); }
  catch (error) { await file.dispose(); throw error; }
  held.leases++;
  if (!held.file) held.file = Promise.resolve(file);
  else await file.dispose();
  return { entry, docName: '', access, self, chunked: true };
}

async function readAppFileRange(runtime: AppFileRuntime, surface: FileSurface, args: { ref: ChatFileRef & { version?: number }; offset: number; length: number }, local?: FileHandle): Promise<AppFileChunk> {
  const { platform } = runtime;
  const { snapshot, snapshotKey, disposeSnapshot, snapshots, touch } = runtime.readSnapshots;
  const { ref, offset, length } = args;
  validateAppFileRange(platform, surface, ref, offset, length);
  const held = snapshot(surface, ref.id, ref.version!);
  const key = snapshotKey(surface, ref.id, ref.version!);
  held.active++;
  clearTimeout(held.timer);
  if (local && held.file) await local.dispose();
  const pending = held.file ??= (local ? Promise.resolve(local) : resolveAppFileHandle(runtime, surface, { id: ref.id, ...(ref.chat ? { chat: ref.chat } : {}) }, ref.version)).then(async file => {
    if (!file || file.revision.version !== ref.version) { await file?.dispose(); throw staleAppFileVersion(); }
    return file;
  });
  try {
    const file = await pending;
    if (held.file !== pending) throw new AppFileError('failed', 'This file read was closed.');
    const account = await platform.account();
    if (file.reader.accountId !== account.userId || file.reader.actorId !== (surface.asAgent ?? account.userId)) {
      held.leases = 0; disposeSnapshot(key, held);
      throw new AppFileError('denied', 'The account reading this file changed. Open it again.');
    }
    if (ref.chat !== undefined && ref.chat !== file.revision.chat_id) throw new AppFileError('invalid', 'The file is in another chat');
    const size = file.revision.size_bytes;
    const at = Math.min(offset, size);
    const bytes = await file.read(at, Math.min(length, size - at));
    if (held.file !== pending) throw new AppFileError('failed', 'This file read was closed.');
    // Own only this range: a resolver may return a view into a larger or pooled backing buffer.
    return { size, offset: at, data: new Uint8Array(bytes) };
  } catch (error) {
    if (held.file === pending) disposeSnapshot(key, held);
    return throwAppFileRangeError(error);
  } finally {
    held.active--;
    if (held.file !== undefined && snapshots.get(key) === held) touch(key, held);
  }
}

function validateAppFileRange(
  platform: FilesPlatform, surface: FileSurface, ref: ChatFileRef & { version?: number }, offset: number, length: number,
): asserts ref is Extract<ChatFileRef, { id: string }> & { version: number } {
  if (!('id' in ref) || !Number.isSafeInteger(ref.version) || ref.version! < 1 || !Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 0 || length > FILE_CHUNK_BYTES) {
    throw new AppFileError('invalid', 'A file range needs its opened version, a non-negative offset, and at most 512 KiB.');
  }
  if (ref.id !== surface.itemId && !platform.hasCapability(surface.extensionId, 'files:read') && !platform.hasCapability(surface.extensionId, 'files:write')) {
    throw new AppFileError('denied', 'Reading this file needs "files:read" or "files:write"');
  }
}

function throwAppFileRangeError(error: unknown): never {
  if (error instanceof MissingFileObjectError || error instanceof AppFileError && error.code === 'not-found') throw staleAppFileVersion();
  if (isFileIntegrityError(error)) throw integrityRefusal(error);
  throw error;
}

/** Found rows as entries, each with its chat's name — a private chat goes by the other one in it, as its panel says. */
async function foundAppFileEntries(runtime: AppFileRuntime, token: string, rows: readonly FoundRow[], viewerId: string): Promise<AppFileEntry[]> {
  const { platform } = runtime;
  const entries = await entriesOf(token, rows, platform, viewerId);
  const dms = [...new Set(rows.filter((row) => row.chat_kind === 'dm').map((row) => row.chat_id))];
  const peers = await peerNamesOf(token, dms, viewerId, platform.identities);
  return entries.map((entry, i) => {
    const row = rows[i]!;
    return { ...entry, chatName: row.chat_kind === 'dm' ? (peers.get(row.chat_id) ?? '') : (row.chat_name ?? ''), ...(row.opened_at ? { openedAt: row.opened_at } : {}) };
  });
}

/** Bytes behind a row that is gone (or never made it): one left in the bucket is said, not swallowed. */
async function removeUnusedAppFileBytes(runtime: AppFileRuntime, token: string, pointers: string[], left: string): Promise<void> {
  const { platform } = runtime;
  const removed = await storageClient(token).storage.from(WORKSPACE_BUCKET).remove(pointers)
    .catch((thrown: unknown) => ({ error: thrown instanceof Error ? thrown : new Error(String(thrown)) }));
  if (removed.error) platform.warn(left, { pointers, error: removed.error.message });
}

async function appFileEntry(runtime: AppFileRuntime, token: string, row: ItemRow, actor: string): Promise<AppFileEntry> {
  const { platform } = runtime;
  return (await entriesOf(token, [row], platform, actor))[0]!;
}

function prepareAppFileOpening(runtime: AppFileRuntime, row: ItemRow, actor: string, asAgent: string | null = null): { opening?: PreparedChatFile } {
  const { platform } = runtime;
  if (row.kind !== 'document') return {};
  // The file is authorized. Its existing shared connection can open while its page starts.
  platform.sync.ensureFor(asAgent);
  return { opening: { entry: entryOf(row), epoch: row.epoch, actor, expiresAt: Date.now() + 5_000 } };
}

async function appFileReaderName(runtime: AppFileRuntime, token: string, userId: string): Promise<string> {
  const { selfNames, platform } = runtime;
  const known = selfNames.get(userId);
  if (known !== undefined) return known;
  // No row opens the file unnamed; a read that failed is said, and never kept as this person's name.
  const name = (await platform.identities(token, [userId]))[0]?.name ?? '';
  selfNames.set(userId, name);
  return name;
}

/** Who this person is, as an open file stamps them (`AppFileOpened.self`): a working copy's files say the same. */
async function appFileCurrentReader(runtime: AppFileRuntime): Promise<AppFileOpened['self']> {
  const { platform } = runtime;
  const { token, userId } = await platform.account();
  return { userId: personId(userId), name: await appFileReaderName(runtime, token, userId) };
}

type AppFileOpenOptions = { ref: ChatFileRef; readOnly?: boolean; deferDetails?: boolean; expectedVersion?: number };

async function openAppFile(runtime: AppFileRuntime, surface: FileSurface, args: AppFileOpenOptions, opening?: PreparedChatFile): Promise<AppFileOpened> {
  const { platform } = runtime;
  // The version the page knows (its entry's) is answered by this device's records, if it keeps it; the current one is asked.
  const local = args.expectedVersion === undefined ? null : await openLocalAppFile(runtime, surface, args.ref, args.expectedVersion);
  if (local) return openStoredAppFile(runtime, surface, local.entry, 'ro', local.self, local.file);
  const { token, userId } = await platform.account();
  const actor = surface.asAgent ?? userId;
  const named = matchesAppFileOpening(opening, surface, args, actor);
  if (named && 'known' in opening) return openKnownAppFile(runtime, surface, args, opening, actor);
  const liveOpening = liveAppFileOpening(platform, opening, named, args);
  const resolved = liveOpening ? null : await resolve(surface, { token, userId }, args.ref);
  const row = resolved?.row;
  if (row?.kind === 'folder') throw notAFile(row);
  const entry = await claimEntry(liveOpening ? liveOpening.entry : entryOf(row!), platform.claimant);
  const handedOver = !!liveOpening || resolved!.handedOver;
  // A stored file (an image, a clip, a sound) opens read-only, as its bytes: there is no document to edit or sync.
  const stored = !!row && row.kind !== 'document';
  const { access, needs } = appFileOpenGrant(platform, surface, args, handedOver, stored);
  const self = { userId: personId(actor), name: await appFileReaderName(runtime, token, actor) };
  // @@@named-version - A version named is that snapshot, never the file as it is now (gugu-dev#1865): a live text file's
  // content is never a version, and a stored file's older version is not its content. Read-only, from that version's bytes.
  if (row && args.expectedVersion !== undefined && (row.kind === 'document' || args.expectedVersion !== row.version)) {
    const file = (await resolveAppFileHandle(runtime, surface, { id: row.id }, args.expectedVersion))!;
    return openStoredAppFile(runtime, surface, await claimEntry(entryOf(itemRowAtVersion(row, file.revision)), platform.claimant), 'ro', self, file);
  }
  if (stored) return openStoredAppFile(runtime, surface, await appFileEntry(runtime, token, row!, actor), access, self);
  const epoch = liveOpening ? liveOpening.epoch : row!.epoch;
  return openLiveAppFile(platform, surface, args, epoch, token, actor, entry, self, { access, needs });
}

function liveAppFileOpening(
  platform: FilesPlatform, opening: PreparedChatFile | undefined, named: boolean, args: AppFileOpenOptions,
): Extract<PreparedChatFile, { expiresAt: number }> | undefined {
  const live = opening && 'expiresAt' in opening && opening.expiresAt > Date.now();
  const usable = named && live;
  if (opening && !usable) platform.warn('File opening authorization was not used; reading the file again', { item: opening.entry.id, expired: !live, version: args.expectedVersion !== undefined && args.expectedVersion !== opening.entry.version });
  return usable ? opening : undefined;
}

function matchesAppFileOpening(
  opening: PreparedChatFile | undefined, surface: FileSurface, args: AppFileOpenOptions, actor: string,
): opening is PreparedChatFile {
  return !!opening && opening.actor === actor && surface.itemId === opening.entry.id && 'id' in args.ref && args.ref.id === opening.entry.id && (args.ref.chat === undefined || args.ref.chat === opening.entry.chat) && (args.expectedVersion === undefined || args.expectedVersion === opening.entry.version);
}

// The version its message names, the server not reachable when it was clicked: this machine's bytes of it, read-only,
// opened at once. No authorization rides on it, so nothing about it expires: the page takes its opening once
// (`takeOpening`). The server is asked once more, behind the bytes: refused this reader (withdrawn, gone, expired),
// this machine forgets that version and it does not open again; no answer (still offline) leaves it. The question
// carries no page signal (the resolver's `lastKnown`), so closing the page first still hears the refusal.
async function openKnownAppFile(
  runtime: AppFileRuntime, surface: FileSurface, args: AppFileOpenOptions, opening: Extract<PreparedChatFile, { known: FileRevision }>, actor: string,
): Promise<AppFileOpened> {
  const { platform, selfNames } = runtime;
  const { known } = opening;
  const file = (await resolveAppFileHandle(runtime, surface, args.ref, known.version ?? undefined, false, known))!;
  void file.acknowledgement?.().catch(async (error: unknown) => {
    if (!isFileAccessRefusal(error)) return;
    await platform.forgetFile?.(known.item_id!, known.version!).catch((failure: unknown) => platform.warn('File not forgotten', { item: known.item_id, error: String(failure) }));
  });
  return openStoredAppFile(runtime, surface, await claimEntry(opening.entry, platform.claimant), 'ro', { userId: personId(actor), name: selfNames.get(actor) ?? '' }, file);
}

function appFileOpenGrant(
  platform: FilesPlatform, surface: FileSurface, args: AppFileOpenOptions, handedOver: boolean, stored: boolean,
): Pick<Grant, 'access' | 'needs'> {
  let access: Grant['access'];
  let needs: Grant['needs'];
  if (handedOver) {
    access = args.readOnly || stored ? 'ro' : 'rw';
    needs = null;
  } else if (!args.readOnly && !stored && platform.hasCapability(surface.extensionId, 'files:write')) {
    access = 'rw';
    needs = 'files:write';
  } else if (platform.hasCapability(surface.extensionId, 'files:read') || platform.hasCapability(surface.extensionId, 'files:write')) {
    access = 'ro';
    needs = platform.hasCapability(surface.extensionId, 'files:read') ? 'files:read' : 'files:write';
  } else {
    throw new AppFileError('denied', 'Not permitted: opening a file other than the one this page was opened for needs "files:read" or "files:write"');
  }
  return { access, needs };
}

async function openLiveAppFile(
  platform: FilesPlatform, surface: FileSurface, args: AppFileOpenOptions, epoch: number,
  token: string, actor: string, entry: AppFileEntry, self: AppFileOpened['self'], { access, needs }: Pick<Grant, 'access' | 'needs'>,
): Promise<AppFileOpened> {
  if (typeof epoch !== 'number') throw new AppFileError('failed', `${entry.name}: the server did not say which version of the file is open`);
  const docName = `${entry.id}@${epoch}`;
  const page = platform.sync.pageFor(surface.pageId, surface.extensionId);
  const details = async () => (await entryDetails(token, [entry], platform.identities, actor))[0]!;
  platform.sync.grant(page, { docName, itemId: entry.id, access, needs, ...(surface.asAgent ? { asAgent: surface.asAgent } : {}), ...(args.deferDetails ? { details } : {}) });
  return { entry: args.deferDetails ? { ...entry, detailsPending: true } : await details(), docName, access, self };
}

/** A file the page may read: the one handed to it, or any other with `files:read`/`:write`. */
async function readableAppFile(runtime: AppFileRuntime, surface: FileSurface, account: { token: string; userId: string }, ref: ChatFileRef, what: 'saving' | 'opening' | 'forwarding'): Promise<ItemRow> {
  const { row } = await resolve(surface, account, ref);
  if (row.kind === 'folder') throw notAFile(row);
  assertAppMayNameFile(runtime, surface, row.id, what);
  return row;
}

/** The check `readable` makes, before anything is read: a file other than the page's own needs `files:read`/`:write`. */
function assertAppMayNameFile(runtime: AppFileRuntime, surface: FileSurface, itemId: string, what: 'saving' | 'opening' | 'forwarding'): void {
  const { platform } = runtime;
  if (itemId !== surface.itemId && !platform.hasCapability(surface.extensionId, 'files:read') && !platform.hasCapability(surface.extensionId, 'files:write')) {
    throw new AppFileError('denied', `Not permitted: ${what} a file other than the one this page was opened for needs "files:read" or "files:write"`);
  }
}

/**
 * `folder` (子文件夹): only what is directly in it — its path or id, '' the top — found the way the database finds it
 * (`workspace_list_as`, the person's as an agent's); not given, every file and folder of the chat. `kind: 'folder'`: only
 * folders; `name`: only names containing it. Newest change first. `limit`: one page of that order from `offset`
 * (a page that comes back full may have more after it); not given, every row.
 */
async function listAppGroupFiles(runtime: AppFileRuntime, chatId: string, as: { asAgent?: string | null } & ChatListOptions = {}): Promise<AppFileEntry[]> {
  const { platform } = runtime;
  const { token, userId } = await platform.account();
  // Acting for an agent (A2): what the agent sees, by its own membership — never the person's chats (#6492).
  const actor = as.asAgent ?? userId;
  const rows = as.limit === undefined
    ? await listedRows(token, {
      p_chat_id: chatId, p_as_user_id: actor,
      ...(as.folder !== undefined ? { p_folder: as.folder.replace(/^\/+|\/+$/g, '') } : {}),
      ...(as.kind ? { p_kind: as.kind } : {}),
      ...(as.name ? { p_name: as.name } : {}),
    })
    : await agentRows(token, 'workspace_list_as', {
      p_chat_id: chatId, p_as_user_id: actor,
      ...(as.folder !== undefined ? { p_folder: as.folder.replace(/^\/+|\/+$/g, '') } : {}),
      ...(as.kind ? { p_kind: as.kind } : {}),
      ...(as.name ? { p_name: as.name } : {}),
      p_offset: as.offset ?? 0, p_limit: as.limit,
    });
  return listedEntriesOf(token, rows, platform, actor);
}

/**
 * Some of a chat's files by id, as `groupFiles` gives them — what a page hears in `files.onChanged({ chat })` when the
 * account's revisions named them (#7257): the ones still there, and the ids that are not (gone, or no longer seen by
 * whoever reads). One read per file through the door.
 */
async function readAppGroupEntries(runtime: AppFileRuntime, chatId: string, ids: readonly string[], as: { asAgent?: string | null } = {}): Promise<{ entries: AppFileEntry[]; gone: string[] }> {
  const { platform } = runtime;
  const wanted = [...new Set(ids)].filter((id) => UUID.test(id));
  if (wanted.length === 0) return { entries: [], gone: [] };
  const { token, userId } = await platform.account();
  const rows = (await Promise.all(wanted.map((id) => itemById(token, id, as.asAgent ?? userId)))).filter((row): row is ItemRow => row !== null);
  if (rows.some((row) => row.chat_id !== chatId)) chatId = await resourceChatIdOf(token, chatId, as.asAgent ?? userId);
  const here = await Promise.all(rows.filter((row) => row.chat_id === chatId).map((row) => asListed(token, row, as.asAgent ?? userId)));
  const found = new Set(here.map((row) => row.id));
  return { entries: await listedEntriesOf(token, here, platform, as.asAgent ?? userId), gone: wanted.filter((id) => !found.has(id)) };
}

/**
 * What a page hears of a chat's files a batch of revisions named (#7257): those files (`groupEntries`), or — `all`, past
 * so many ids or when every one changed (who opens which) — every file of the chat, the named ids not among them gone.
 */
async function readAppGroupChange(runtime: AppFileRuntime, chatId: string, wanted: { ids: readonly string[]; all: boolean }, as: { asAgent?: string | null } = {}): Promise<{ entries: AppFileEntry[]; gone: string[] }> {
  if (!wanted.all) return readAppGroupEntries(runtime, chatId, wanted.ids, as);
  const entries = await listAppGroupFiles(runtime, chatId, as);
  const there = new Set(entries.map((entry) => entry.id));
  return { entries, gone: [...new Set(wanted.ids)].filter((id) => !there.has(id)) };
}

/**
 * 子文件夹: a file or folder into another folder (`folder`: its path or id, '' the top — made all the way down when it
 * is not there; not given, where it is), renamed too when `name` is given. One door for the person and an agent
 * (`workspace_move_as`): a name that folder already has is `name-taken`, the 「附件」 folder `denied`.
 */
async function moveAppFile(runtime: AppFileRuntime, surface: FileSurface, args: { ref: ChatFileRef; folder?: unknown; name?: unknown }): Promise<AppFileEntry> {
  const { platform } = runtime;
  const { token, userId } = await platform.account();
  const folder = folderOf(args.folder);
  const name = args.name === undefined || args.name === null ? null : String(args.name).trim();
  if (name === '') throw new AppFileError('invalid', 'A file needs a name');
  if (folder === undefined && name === null) {
    throw new AppFileError('invalid', 'files.move(file, { folder, name }) puts it in another folder, renames it, or both: say which');
  }
  const { row } = await resolve(surface, { token, userId }, args.ref);
  const moved = await agentRow(token, 'workspace_move_as', { p_item_id: row.id, p_as_user_id: surface.asAgent ?? userId, p_folder: folder ?? null, p_name: name });
  return appFileEntry(runtime, token, { ...moved, metadata: row.metadata }, surface.asAgent ?? userId);
}

/** Host-only metadata for a separately authorized, bounded file payload read. */
async function appFilePayloadMetadata(runtime: AppFileRuntime, surface: FileSurface, args: { ref: ChatFileRef }) {
  const { platform } = runtime;
  surface.signal?.throwIfAborted();
  const account = await platform.account();
  surface.signal?.throwIfAborted();
  const row = await readableAppFile(runtime, surface, account, args.ref, 'opening');
  surface.signal?.throwIfAborted();
  return { id: row.id, chat: row.chat_id, name: row.filename, contentType: row.content_type,
    version: row.version, size: row.size_bytes ?? null, live: row.kind === 'document' };
}

/** Diagnostic only; no bridge capability exposes this counter. */
function appFileReadHandleCount(runtime: AppFileRuntime) {
  const { snapshots } = runtime.readSnapshots;
  return [...snapshots.values()].filter(entry => entry.file !== undefined).length;
}

async function appFileResourceChat(runtime: AppFileRuntime, chatId: string, as: { asAgent?: string | null } = {}): Promise<string> {
  const { platform } = runtime;
  const { token, userId } = await platform.account();
  return resourceChatIdOf(token, chatId, as.asAgent ?? userId);
}

/** After `stale-epoch:<n>`: the same file at its new epoch; the old open file is dropped. */
async function reopenAppFile(runtime: AppFileRuntime, surface: FileSurface, args: { ref: Extract<ChatFileRef, { id: string }>; readOnly?: boolean }): Promise<AppFileOpened> {
  const { platform } = runtime;
  const opened = await openAppFile(runtime, surface, { ref: args.ref, ...(args.readOnly ? { readOnly: true } : {}) });
  const itemId = opened.entry.id;
  platform.sync.revoke(surface.pageId, null, (grant) => grant.itemId === itemId && grant.docName !== opened.docName);
  return opened;
}

async function closeAppFile(runtime: AppFileRuntime, surface: FileSurface, args: { docName?: string; ref?: ChatFileRef & { version?: number } }): Promise<void> {
  const { platform } = runtime;
  const { snapshotKey, snapshots, disposeSnapshot } = runtime.readSnapshots;
  if (args.ref && 'id' in args.ref && typeof args.ref.version === 'number') {
    const key = snapshotKey(surface, args.ref.id, args.ref.version);
    const held = snapshots.get(key);
    if (held) { held.leases = Math.max(0, held.leases - 1); if (!held.leases) await disposeSnapshot(key, held); }
  }
  if (args.docName) platform.sync.ungrant(surface.pageId, args.docName);
}

/** The chat a file is in, as this person sees it: a file handed to a program by its id says (F16). */
async function appFileChatOf(runtime: AppFileRuntime, itemId: string): Promise<string> {
  const { platform } = runtime;
  const local = await localAppFileRevision(runtime, String(itemId));
  if (local?.chat_id) return local.chat_id;
  const { token, userId } = await platform.account();
  const row = await itemById(token, String(itemId), userId);
  if (!row) throw new AppFileError('not-found', 'No such file in a chat you are in');
  return row.chat_id;
}

/** A person's folder preference, scoped to the source chat and shared across their devices. Never an API filter. */
async function appFileViewPreferences(runtime: AppFileRuntime, chatId: string, showAppData?: boolean, bound?: string | null): Promise<{ showAppData: boolean }> {
  const { platform } = runtime;
  const { token, userId } = await platform.account();
  // `bound`: the asking page's own chat, already its resource container when it was drawn.
  const source = chatId === bound ? chatId : await resourceChatIdOf(token, chatId, userId);
  const client = createGuguSupabaseClient({ schema: 'identity', headers: { Authorization: `Bearer ${token}` } }) as unknown as VersionedSettingsTableClient;
  const scope = `chat:${source}` as const;
  if (showAppData !== undefined) {
    if (typeof showAppData !== 'boolean') throw new AppFileError('invalid', 'showAppData must be a boolean');
    await updateUserSettingsConfig(client, userId, scope, (latest) => ({ ...latest, workspace: {
      ...(latest.workspace && typeof latest.workspace === 'object' && !Array.isArray(latest.workspace) ? latest.workspace : {}),
      show_app_data: showAppData,
    } }));
    return { showAppData };
  }
  const config = await readUserSettingsConfig(client, userId, scope);
  const workspace = config.workspace && typeof config.workspace === 'object' && !Array.isArray(config.workspace)
    ? config.workspace as Record<string, unknown> : {};
  return { showAppData: workspace.show_app_data === true };
}

/**
 * Files across every chat whoever reads is in — the person, or the agent its page works as (its own membership) — found
 * by a piece of their path, newest first; and the ones this person opened last (`noteOpened`), in the chats whoever reads
 * is still in. One read each, joined from the reader's chats in the database.
 */
async function searchAppFiles(runtime: AppFileRuntime, args: AppFileSearch, as: { asAgent?: string | null } = {}): Promise<AppFileEntry[]> {
  const { platform } = runtime;
  const { token, userId } = await platform.account();
  const rows = await agentRows(token, 'workspace_search', {
    p_query: args.query ?? null,
    p_suffixes: args.suffixes ?? null,
    p_limit: args.limit ?? 50,
    p_as_user_id: as.asAgent ?? null,
  });
  return foundAppFileEntries(runtime, token, rows as FoundRow[], as.asAgent ?? userId);
}

async function recentAppFiles(runtime: AppFileRuntime, args: { limit?: number }, as: { asAgent?: string | null } = {}): Promise<AppFileEntry[]> {
  const { platform } = runtime;
  const { token, userId } = await platform.account();
  const rows = await agentRows(token, 'workspace_recent', { p_limit: args.limit ?? 50, p_as_user_id: as.asAgent ?? null });
  return foundAppFileEntries(runtime, token, rows as FoundRow[], as.asAgent ?? userId);
}

/**
 * One of them, as `openTarget` answers for a page: what to open, and what kind of file it is. `chatId` omitted (a
 * link names only the file): the chat is the file's own, in the answer.
 */
async function readAppGroupFile(runtime: AppFileRuntime, chatId: string | undefined, itemId: string, version?: number) {
  const { platform } = runtime;
  // Its current version is the database's to say: this device's records know only the versions it keeps.
  const { token, userId } = await platform.account();
  const { row, known } = await resolveAppGroupFile(platform, token, userId, chatId, itemId, version);
  // @@@snapshot-open - A version named (a message's attachment, a `?v=` link) is that snapshot, never the file as it is now
  // (gugu-dev#1865): it opens read-only from that version's bytes. A live text file's content is never a version, so its
  // named version always opens so; a stored file's current version is its content, which opens as the file.
  if (!known && version !== undefined && (row.kind === 'document' || version !== row.version)) {
    const snapshot = await platform.resolveFile?.({ id: row.id }, null, { version });
    if (snapshot?.status !== 'ready') throw new AppFileError('not-found', `${row.filename} has no saved copy of version ${version}`);
    const revision = snapshot.revision;
    await snapshot.dispose();
    const at = itemRowAtVersion(row, revision);
    return { chatId: row.chat_id, itemId: row.id, snapshot: version, name: row.filename, typedName: typedFileName({ name: row.filename, contentType: row.content_type }),
      file: { document: false, contentType: row.content_type, version, size: revision.size_bytes },
      opening: { entry: entryOf(at), epoch: 0, actor: userId, known: revision } };
  }
  return { chatId: row.chat_id, itemId: row.id, name: row.filename, typedName: typedFileName({ name: row.filename, contentType: row.content_type }), file: { document: row.kind === 'document', contentType: row.content_type, version: row.version, size: row.size_bytes ?? 0 },
    ...(known ? { opening: { entry: entryOf(row), epoch: 0, actor: userId, known } } : prepareAppFileOpening(runtime, row, userId)) };
}

async function resolveAppGroupFile(
  platform: FilesPlatform, token: string, userId: string, chatId: string | undefined, itemId: string, version: number | undefined,
): Promise<{ row: ItemRow; known: FileRevision | null }> {
  // Refused (not there, or not in a chat this account is in): what this machine read of it no longer opens offline.
  let row: ItemRow | null, known: FileRevision | null = null;
  try { row = await itemById(token, String(itemId), userId); }
  catch (error) {
    // @@@offline-known-version - the server did not answer (it did not refuse): the file opens at the version its
    // message names, else the latest one read here, from this machine's bytes of it (`open`, `opening.known`). A
    // refusal stays an error, and so does a version whose bytes are not here.
    if (!unanswered(error)) {
      if (error instanceof AppFileError && error.code === 'denied') await forgetUnlistedAppFile(platform, itemId);
      throw error;
    }
    known = await platform.knownFile?.(String(itemId), version) ?? null;
    if (!known?.chat_id || (chatId !== undefined && chatId !== known.chat_id)) throw error;
    row = itemRowOfRevision(known);
  }
  if (!known && row && chatId !== undefined && row.chat_id !== chatId) chatId = await resourceChatIdOf(token, chatId, userId);
  if (!row || (chatId !== undefined && row.chat_id !== chatId)) {
    if (!row) await forgetUnlistedAppFile(platform, itemId);
    throw new AppFileError('not-found', 'No such file in this chat');
  }
  return { row, known };
}

function forgetUnlistedAppFile(platform: FilesPlatform, itemId: string): Promise<void> | undefined {
  return platform.forgetFile?.(String(itemId)).catch((error: unknown) => platform.warn('File not forgotten', { item: itemId, error: String(error) }));
}

/**
 * API 57 `among`: of the files a page showed with the one it opened, those the image viewer pages to — images of that
 * file's chat with a cloud copy to read, in the page's order — from one listing of the chat. None when the opened one
 * is not such an image itself: it opens alone.
 */
async function appFileImagesAmong(runtime: AppFileRuntime, chatId: string, itemId: string, ids: readonly string[]): Promise<ViewedImage[]> {
  const { platform } = runtime;
  if (!ids.includes(itemId)) return [];
  const { token, userId } = await platform.account();
  const rows = new Map((await rowsOfChat(token, chatId, userId)).map((row) => [row.id, row]));
  const viewed = ids.flatMap((id) => {
    const row = rows.get(id);
    const readable = row && row.kind === 'file' && !row.host_device_id && (row.availability ? row.availability === 'available' : !row.copy_expired_at)
      && isRenderableImage(row.filename, row.content_type);
    return readable ? [{ itemId: row.id, version: row.version, name: row.filename, contentType: row.content_type }] : [];
  });
  return viewed.some((image) => image.itemId === itemId) && viewed.length > 1 ? viewed : [];
}

/**
 * An App opened in a chat other than as a page of its own: the file it names for the chat (API 14 `chatFile`), at the top
 * of the folder, made empty for the person the first time (`{}` for JSON, a JSON file holding an object; the App fills
 * it; two making it at once both open the first, `madeOnce`) — or else the files here it opens (摩擦单 F51).
 */
async function openAppInChat(this: { groupFile(chatId: string | undefined, itemId: string, version?: number): ReturnType<typeof readAppGroupFile> }, runtime: AppFileRuntime, chatId: string, manifest: ExtensionManifest | undefined): Promise<AppInChat> {
  const { platform } = runtime;
  if (!manifest) throw new AppFileError('not-found', 'That App is not installed here');
  const tab = manifest.contributes.tabs.find((candidate) => candidate.chatFile !== undefined);
  if (!tab?.chatFile) return { files: filesOpenedBy(await listAppGroupFiles(runtime, chatId), manifest.id) };
  const name = tab.chatFile;
  const candidate = fileOpenersFor(name, [manifest], 'chat').find((opener) => opener.tabKind === `${manifest.id}.${tab.name}`);
  if (!candidate) throw new AppFileError('invalid', `${manifest.id}.${tab.name} does not open ${name} in a chat`);
  const { token, userId } = await platform.account();
  const row = await madeOnce(token, chatId, undefined, name, userId, () =>
    insertDocument(token, { chatId, name, content: contentTypeOf(name) === 'application/json' ? '{}' : '', sourceMessageIds: [], parentId: null }, userId));
  return { open: { ...(await this.groupFile(chatId, row.id)), choice: { kind: 'one', candidate } } };
}

/** `folder` (子文件夹): the folder it goes in, made all the way down when it is not there; not given, the top. */
async function createAppFile(runtime: AppFileRuntime, chatId: string, args: { name: string; content: string; sourceMessageIds?: unknown; folder?: unknown; ifExists?: unknown }, as: { asAgent?: string | null; extensionId?: string } = {}): Promise<AppFileEntry> {
  const { platform } = runtime;
  const { token, userId } = await platform.account();
  const name = String(args.name ?? '').trim();
  if (!name) throw new AppFileError('invalid', 'A file needs a name');
  const sourceMessageIds = sourceMessageIdsOf(args.sourceMessageIds);
  const folder = folderOf(args.folder);
  const content = String(args.content ?? '');
  if (contentTypeOf(name) === 'application/json') {
    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch {
      throw new AppFileError('invalid', 'That is not valid JSON');
    }
    // The open file's root is a map: a JSON file whose top is not an object could never open.
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new AppFileError('invalid', 'A JSON file must hold an object at the top');
    }
  }
  const actor = as.asAgent ?? userId;
  const make = async () => insertDocument(token, { chatId, name, content, sourceMessageIds, parentId: await folderIdFor(token, chatId, folder, actor) }, actor);
  if (args.ifExists !== undefined && args.ifExists !== 'use') throw new AppFileError('invalid', "files.create: ifExists is 'use' or not given");
  return appFileEntry(runtime, token, args.ifExists === 'use' ? await madeOnce(token, chatId, folder, name, actor, make) : await make(), actor);
}

/** 子文件夹: a chat's folder at `path`, made all the way down — one already there is answered as it is. */
async function makeAppFileFolder(runtime: AppFileRuntime, chatId: string, args: { path?: unknown }, as: { asAgent?: string | null } = {}): Promise<AppFileEntry> {
  const { platform } = runtime;
  const { token, userId } = await platform.account();
  const path = typeof args.path === 'string' ? args.path.trim() : '';
  if (!path || path === '/') throw new AppFileError('invalid', "files.mkdir({ chat, path }) needs the folder's path, such as '合同/2026'");
  const actor = as.asAgent ?? userId;
  return appFileEntry(runtime, token, await agentRow(token, 'workspace_mkdir_as', { p_chat_id: chatId, p_as_user_id: actor, p_path: path }), actor);
}

/**
 * 「设为临时 / 一直保留」 (gugu-supabase #68): the cloud copy of a chat file's current version cleared after the uploader's
 * temporary period, counted from now — or kept until someone deletes it. Only its uploader changes it (`denied`); a file
 * with no cloud copy has nothing to keep (`invalid`).
 */
async function setAppFileRetention(runtime: AppFileRuntime, surface: FileSurface, args: { refs: readonly ChatFileRef[]; how: unknown }): Promise<{ changed: number }> {
  const { platform } = runtime;
  if (args.how !== 'temporary' && args.how !== 'permanent') throw new AppFileError('invalid', "files.keep(files, how): how is 'temporary' or 'permanent'");
  if (!Array.isArray(args.refs) || args.refs.length === 0) throw new AppFileError('invalid', 'files.keep(files, how): give one file or more');
  const { token, userId } = await platform.account();
  const rows = await Promise.all(args.refs.map(async (ref: ChatFileRef) => (await resolve(surface, { token, userId }, ref)).row));
  const folder = rows.find((row) => row.kind === 'folder');
  if (folder) throw notAFile(folder);
  // One call per 500 (the door's most); a refusal is the whole call's — the caller hands only its own uploads.
  let changed = 0;
  for (let at = 0; at < rows.length; at += 500) {
    const { data, error }: PostgrestSingleResponse<unknown> = await chatClient(token).rpc('file_storage_mark_as', {
      p_refs: rows.slice(at, at + 500).map((row) => ({ item_id: row.id })), p_action: args.how, p_as: surface.asAgent ?? userId,
    });
    if (error) throw new AppFileError(codeOf(error), error.message);
    changed += typeof data === 'number' ? data : 0;
  }
  return { changed };
}

/** Rename in place: only its name changes (真源 §2.5) — a move that stays in its folder. The folder App's edit(item_id, name) for an agent. */
async function renameAppFile(runtime: AppFileRuntime, surface: FileSurface, args: { ref: ChatFileRef; name: string }): Promise<AppFileEntry> {
  const name = String(args.name ?? '').trim();
  if (!name) throw new AppFileError('invalid', 'A file needs a name');
  return moveAppFile(runtime, surface, { ref: args.ref, name });
}

/**
 * A file, or a folder with everything in it (子文件夹), through the door: every one of them deletable by whoever asks,
 * or none goes. The kept versions' bytes are read first (the history rows go with the rows); after, only the bytes of
 * the rows the door says it deleted go — a file moved out of the folder meanwhile kept its row, and keeps its bytes
 * (one moved in meanwhile goes with its current bytes; its older versions' are left, unreferenced, not lost).
 */
async function removeAppFile(runtime: AppFileRuntime, surface: FileSurface, args: { ref: ChatFileRef }): Promise<void> {
  const { platform } = runtime;
  const { token, userId } = await platform.account();
  const actor = surface.asAgent ?? userId;
  const { row } = await resolve(surface, { token, userId }, args.ref);
  let stored: ItemRow[] = row.kind === 'file' ? [row] : [];
  if (row.kind === 'folder') {
    const all = await rowsOfChat(token, row.chat_id, actor);
    const inside = new Set([row.id]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const other of all) {
        if (other.parent_id && inside.has(other.parent_id) && !inside.has(other.id)) {
          inside.add(other.id);
          grew = true;
        }
      }
    }
    stored = all.filter((other) => inside.has(other.id) && other.kind === 'file');
  }
  const kept = new Map(await Promise.all(stored.map(async (other) => [other.id, await versionPointers(token, other, actor)] as const)));
  const gone = await agentRows(token, 'workspace_delete_as', { p_item_id: row.id, p_as_user_id: actor });
  // The rows went first, then the bytes behind them: never a row pointing at nothing.
  const bytes = [...new Set(gone.flatMap((other) => [...(other.kind === 'file' && other.pointer ? [other.pointer] : []), ...(kept.get(other.id) ?? [])]))];
  if (bytes.length > 0) await removeUnusedAppFileBytes(runtime, token, bytes, row.kind === 'folder' ? 'a deleted folder left bytes in the bucket' : 'a deleted file left bytes in the bucket');
}

/**
 * G2 A file's kept versions, newest first — read like opening it read-only, through `workspace_versions_as` (the
 * person, or the agent an App's program acts for: one path). Restoring one is writing it back as a change of now.
 */
/**
 * Whether whoever works the page (the person, or the agent it works as) may delete each of these chat files, in
 * the order asked — the database's rule, the one its delete keeps (`workspace_deletable_as`). Asked as a file's menu
 * opens, for that file: a list never carries it (a whole folder's answer cost seconds and held its first screen).
 */
async function appFilesCanDelete(runtime: AppFileRuntime, surface: FileSurface, args: { refs: readonly ChatFileRef[] }): Promise<boolean[]> {
  const { platform } = runtime;
  if (args.refs.length === 0) return [];
  const { token, userId } = await platform.account();
  const ids = await Promise.all(args.refs.map(async (ref) => ('id' in ref ? ref.id : (await resolve(surface, { token, userId }, ref)).row.id)));
  // A set of ids, as PostgREST answers a SETOF uuid.
  const allowed = new Set(await agentRows(token, 'workspace_deletable_as', { p_item_ids: ids, p_as_user_id: surface.asAgent ?? userId }) as unknown as string[]);
  return ids.map((id) => allowed.has(id));
}

async function listAppFileVersions(runtime: AppFileRuntime, surface: FileSurface, args: { ref: ChatFileRef }): Promise<AppFileVersion[]> {
  const { platform } = runtime;
  const { token, userId } = await platform.account();
  const row = await readableAppFile(runtime, surface, { token, userId }, args.ref, 'opening');
  const { data, error }: PostgrestSingleResponse<unknown> = await chatClient(token).rpc('workspace_versions_as', { p_item_id: row.id, p_as_user_id: surface.asAgent ?? userId });
  if (error) throw new AppFileError('failed', `${row.filename}: its versions could not be read: ${error.message}`);
  const kept = (data as { n: number; made_by: string | null; made_at: string; size_bytes: number | null; availability?: AppFileEntry['availability']; expired_at?: string | null }[] | null) ?? [];
  const ids = [...new Set(kept.flatMap((version) => (version.made_by ? [version.made_by] : [])))];
  const people = new Map((ids.length ? await platform.identities(token, ids) : []).map((who) => [who.id, who]));
  return kept.map((version) => {
    const who = version.made_by ? people.get(version.made_by) : undefined;
    return {
      n: version.n,
      by: version.made_by ? { id: personId(version.made_by), name: who?.name ?? version.made_by.slice(0, 8), kind: who?.kind ?? 'human' } : null,
      at: version.made_at,
      size: version.size_bytes ?? null,
      ...availabilityOf(version),
    };
  });
}

/** G2 One kept version's content: a text file's text, a stored file's bytes. Gated as `versions`. */
async function readAppFileVersion(runtime: AppFileRuntime, surface: FileSurface, args: { ref: ChatFileRef; n: number }): Promise<AppFileVersionContent> {
  const { platform } = runtime;
  if (!Number.isInteger(args.n)) throw new AppFileError('invalid', 'files.readVersion(file, n) takes a version\'s n, as files.versions gives it');
  const local = await openLocalAppFile(runtime, surface, args.ref, args.n);
  if (local) return { n: args.n, bytes: await appFileBytes(local.file), contentType: local.file.revision.content_type };
  const { token, userId } = await platform.account();
  const row = await readableAppFile(runtime, surface, { token, userId }, args.ref, 'opening');
  const { data, error }: PostgrestSingleResponse<unknown> = await chatClient(token).rpc('workspace_version_as', { p_item_id: row.id, p_as_user_id: surface.asAgent ?? userId, p_n: args.n });
  if (error) throw new AppFileError(codeOf(error), `${row.filename}: ${error.message}`);
  const version = ((Array.isArray(data) ? data[0] : data) ?? null) as { n: number; pointer: string | null; inline_text: string | null; content_type: string } | null;
  if (!version) throw new AppFileError('not-found', `${row.filename} has no version ${args.n}`);
  if (version.inline_text !== null) return { n: version.n, text: version.inline_text };
  const bytes = await appFileBytes((await resolveAppFileHandle(runtime, surface, { id: row.id }, version.n))!);
  // A text file's version held in storage (gugu-dev#1865): its bytes are its text's, given as text as ever.
  if (row.kind === 'document') return { n: version.n, text: new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes) };
  return { n: version.n, bytes, contentType: version.content_type };
}

/**
 * G1 A stored file's content replaced: the same file, its next version. The bytes go to OSS, then the server
 * (attachments/place, `file_replace_as`) — one path for a person and an App's program acting as an agent (the folder App's
 * edit(item_id, path)) — keeps what it had as history; old bucket bytes of versions beyond the newest 50 are removed here.
 * A live text file changes through its open file, never by replacing it.
 * `expectedVersion` (the entry's `version` when it was read), needed: replaced only if it is still that version, else
 * `content-changed` — two writers each starting from what they read, the later one is told instead of winning. A
 * replacement that names no version is refused (`invalid`): one that does not know what it replaces is the one that
 * wipes another's change (10-13). Every way in — a page, an App's program, the phone, and the folder App's
 * edit(item_id, path, expected_version) for an agent — comes through here, so this is the one check.
 */
async function replaceAppFile(runtime: AppFileRuntime, surface: FileSurface, args: { ref: ChatFileRef; file: AppFileUpload; expectedUpdatedAt?: string | null; expectedVersion?: number | null }): Promise<AppFileEntry> {
  const { platform } = runtime;
  const { token, userId } = await platform.account();
  const file = args.file;
  if (!file || !(file.bytes instanceof ArrayBuffer)) throw new AppFileError('invalid', 'files.replace(file, content) takes the new content: a Blob');
  const expected = replacedContentOf(args);
  const { row, handedOver } = await resolve(surface, { token, userId }, args.ref);
  if (!handedOver && !platform.hasCapability(surface.extensionId, 'files:write')) {
    throw new AppFileError('denied', 'Not permitted: replacing a file other than the one this page was opened for needs "files:write"');
  }
  if (row.kind === 'folder') throw notAFile(row);
  if (file.bytes.byteLength > APP_FILE_MAX_BYTES) throw tooLargeError([row.filename]);
  // Whether it changed since it was read is the server's to say, at the write: the one check (gugu-dev#1865).
  const contentType = file.contentType || row.content_type;
  const actor = surface.asAgent ?? userId;
  // The shared publisher keeps a stored file's new version on this device. Null: the ordinary cloud path decides. A text
  // document's next version goes to the server, which checks it against the live text (as message_send's does).
  let published: ItemRow | null = null;
  try {
    if (row.kind === 'file') published = await platform.publishFile?.(row.chat_id, { name: row.filename, contentType, bytes: file.bytes }, row.parent_id, actor,
      undefined, { next: { itemId: row.id, ...(expected.at ? { expectedAt: expected.at } : {}), ...(expected.version !== undefined ? { expectedVersion: expected.version } : {}) } }) ?? null;
  } catch (error) {
    if (/File revision conflict/.test(error instanceof Error ? error.message : String(error))) throw replacedSinceError(row.filename);
    throw new AppFileError(refusalCode(error), `${row.filename} was not replaced: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (published) return appFileEntry(runtime, token, { ...published, metadata: row.metadata }, actor);
  return replaceCloudAppFile(runtime, surface, token, userId, row, file, expected, contentType);
}

async function replaceCloudAppFile(
  runtime: AppFileRuntime, surface: FileSurface, token: string, userId: string, row: ItemRow,
  file: AppFileUpload, expected: ReturnType<typeof replacedContentOf>, contentType: string,
): Promise<AppFileEntry> {
  // #7290 gugu-3: the bytes go to OSS (attachments/upload) and the server makes them the next version (attachments/place);
  // an upload the server refused is nobody's and goes on its own (unclaimed uploads expire).
  const endpoint = configuredEndpoint(token);
  let replaced: ItemRow & { version: number; pruned_pointers: string[] | null };
  try {
    replaced = await withUploadedAttachment(endpoint, { bytes: new Uint8Array(file.bytes), name: row.filename, contentType }, { chat_id: row.chat_id, as: surface.asAgent ?? userId },
      stagingKey => placeAttachment(endpoint, {
        staging_key: stagingKey, item_id: row.id, ...(expected.at ? { expected_updated_at: expected.at } : {}),
        ...(expected.version !== undefined ? { expected_version: expected.version } : {}), as_user_id: surface.asAgent ?? userId, content_type: contentType,
      })) as unknown as ItemRow & { version: number; pruned_pointers: string[] | null };
  } catch (error) {
    if (error instanceof AttachmentsError && error.code === 'version_conflict') throw replacedSinceError(row.filename, error.currentUpdatedAt, error.reason);
    throw new AppFileError(refusalCode(error), `${row.filename} was not replaced: ${error instanceof Error ? error.message : String(error)}`);
  }
  // Versions older than the 50 kept, from before the switch, still have their bytes in the workspace bucket.
  const pruned = replaced.pruned_pointers ?? [];
  if (pruned.length > 0) {
    const removed = await storageClient(token).storage.from(WORKSPACE_BUCKET).remove(pruned);
    if (removed.error) {
      throw new AppFileError('failed', `${row.filename} is replaced (version ${replaced.version}), but ${pruned.length} copies older than its 50 versions could not be removed: ${removed.error.message}`);
    }
  }
  return appFileEntry(runtime, token, { ...replaced, metadata: row.metadata }, surface.asAgent ?? userId);
}

/**
 * Upload each file into a chat's workspace: the bytes to OSS, then the server puts the file in the folder
 * (attachments/place) — a text file (F19, `workspaceUploadKind`, the one rule, applied there) as a live document,
 * anything else as a file item; an upload it refused is nobody's and expires. A project's stored bytes stay on this device.
 * Every size is checked before the first byte goes. Not a transaction across files: if one
 * fails, the ones before it stay, and the rejection names what did not get in.
 */
async function uploadAppFiles(runtime: AppFileRuntime, chatId: string, files: readonly AppFileUpload[], as: { asAgent?: string | null; sourceMessageIds?: unknown; folder?: unknown; keep?: unknown } = {}): Promise<AppFileEntry[]> {
  const { platform } = runtime;
  const { token, userId } = await platform.account();
  const sourceMessageIds = sourceMessageIdsOf(as.sourceMessageIds);
  const folder = folderOf(as.folder);
  // 临时 / 保留: how long a stored copy stays (the server marks it as the uploader marks it later). A text file is a live
  // document, not a stored copy: nothing to mark.
  if (as.keep !== undefined && !FILE_KEEPS.includes(as.keep as FileKeep)) throw new AppFileError('invalid', "keep is 'temporary' or 'permanent'");
  const keep = as.keep as FileKeep | undefined;
  validateAppFileUploads(files);
  // G5 Written as whoever acts — the person, or the agent an App's program works for, by its own membership (#6492).
  // Checked before a byte goes, so a chat they are not in keeps nothing.
  const actor = as.asAgent ?? userId;
  const { error } = await chatClient(token).rpc('workspace_status_as', { p_chat_id: chatId, p_as_user_id: actor });
  if (error) throw new AppFileError(codeOf(error), `Not uploaded: ${error.message}`);
  // 子文件夹: the folder they go in, made all the way down when it is not there; not given, the top.
  const parentId = await folderIdFor(token, chatId, folder, actor);
  const rows: ItemRow[] = [];
  for (const [index, file] of files.entries()) {
    const name = file.name.trim();
    const contentType = file.contentType || contentTypeOf(name);
    try {
      const store = async () => {
        const endpoint = configuredEndpoint(token);
        return await withUploadedAttachment(endpoint, { bytes: new Uint8Array(file.bytes), name, contentType }, { chat_id: chatId, as: actor },
          stagingKey => placeAttachment(endpoint, { staging_key: stagingKey, chat_id: chatId, file_name: name, folder: folder ?? null,
            as_user_id: actor, source_message_ids: sourceMessageIds, content_type: contentType, ...(keep ? { keep } : {}) })) as unknown as ItemRow;
      };
      // A text file goes to the server, which makes it a live document by the shared classifier — as message_send's and
      // the composer's uploads do; only stored bytes are published from a project.
      const published = workspaceUploadKind(name, contentType, new Uint8Array(file.bytes)).kind === 'document'
        ? null : await platform.publishFile?.(chatId, { ...file, contentType }, parentId, actor, store);
      if (published) { rows.push(published); continue; }
      // #7290 gugu-3: a stored file's bytes go to OSS (attachments/upload); the server puts it in the folder (attachments/place),
      // as the agent or the person — the folder made all the way down when it is not there, as folderIdFor does.
      rows.push(await store());
    } catch (error) {
      const notIn = files
        .slice(index)
        .map((f) => f.name)
        .join(', ');
      const why = error instanceof Error ? error.message : String(error);
      // The door's own refusal keeps its code (and detail) — the App branches on it; anything else failed.
      throw new AppFileError(refusalCode(error), `Upload stopped at ${name} (${why}); not uploaded: ${notIn}`, error instanceof AppFileError ? error.detail : undefined);
    }
  }
  // A row per file, in order: each says which file of its folder already had the name it was picked with — the
  // database gave this one 「 (n)」 (子文件夹), and says which — so the App asks about that one, and never guesses from a name.
  const entries = await entriesOf(token, rows, platform, actor);
  return Promise.all(entries.map(async (entry, index) => ({ ...entry, clashWith: await clashOf(token, rows[index]!, files[index]!.name.trim(), actor, (message, data) => platform.warn(message, data)) })));
}

function validateAppFileUploads(files: readonly AppFileUpload[]): void {
  for (const file of files) {
    if (!file || typeof file.name !== 'string' || !file.name.trim() || !(file.bytes instanceof ArrayBuffer)) {
      throw new AppFileError('invalid', 'Each upload needs a name and its bytes');
    }
  }
  const tooLarge = files.filter((file) => file.bytes.byteLength > APP_FILE_MAX_BYTES).map((file) => file.name);
  if (tooLarge.length > 0) throw tooLargeError(tooLarge);
}

/**
 * What saving a file of the workspace takes, gated like opening it read-only: a signed URL
 * for stored bytes, or a document's text as it is now, from the file service (JSON indented) —
 * the read an agent's download makes too (MCP `workspaceDocumentCopy`); `inline_text` is only its
 * last save (B7). Where it goes is the platform's to ask.
 */
/**
 * Where a chat document is (its chat, its path from the top of the folder), read as the signed-in person: the host's
 * own preview of the document gives it that address, so the page's relative URLs land beside it. Null: not theirs.
 */
async function appFileDocumentPlace(runtime: AppFileRuntime, itemId: string): Promise<{ chatId: string; path: string } | null> {
  const { platform } = runtime;
  const { token, userId } = await platform.account();
  const row = await itemById(token, itemId, userId);
  return row && row.kind !== 'folder' ? { chatId: row.chat_id, path: row.path } : null;
}

/**
 * A file a document's page names beside it (`<img src="shots/a.png">`), by its path from the top of the same chat's
 * folder, read as the signed-in person: the database finds it only for a member (`workspace_list_as`), and its bytes
 * come through the one resolver an opened file's do (in the cloud, or fetched from the machine that keeps it). Null:
 * no such file. A file kept on a machine that is off is said as such, before any byte is asked for.
 */
async function readBesideAppDocument(runtime: AppFileRuntime, chatId: string, path: string): Promise<BesideDocument | null> {
  const { platform } = runtime;
  const { token, userId } = await platform.account();
  const rows = (await itemsByPath(token, chatId, path, userId)).filter((row) => row.kind !== 'folder');
  if (rows.length === 0) return null;
  if (rows.length > 1) throw new AppFileError('ambiguous', `More than one file is at ${path}`);
  const row = rows[0]!;
  if (row.kind !== 'file') {
    const text = await readDocumentText({ filesUrl: platform.filesUrl, fetch }, token, row.id, null);
    return { kind: 'text', text, contentType: row.content_type };
  }
  const file = await platform.resolveFile?.({ id: row.id }, null, {});
  if (!file) throw new AppFileError('failed', 'Verified file resolver is not installed');
  if (file.status !== 'ready') return null;
  const { revision } = file;
  if (revision.source === 'local' && revision.host_online === false) {
    await file.dispose();
    return { kind: 'offline', machine: revision.host_label?.trim() ?? '', deviceId: revision.host_device_id ?? '' };
  }
  return { kind: 'file', file, contentType: revision.content_type };
}

/**
 * #1927 A file by its path from the top of one chat's folder, and its text, as the signed-in person — for the host's
 * conversation binding only (`gugu.bindings.read`), which named the chat itself. Each outcome is said: no file there
 * (`missing`), there without bytes yet (`unprepared`), not readable now (`unavailable`); a refusal of the folder's door
 * (not a member any more) throws as it does. The entry goes out whole; the caller keeps what the App may see.
 */
async function readAppFileAtPath(runtime: AppFileRuntime, chatId: string, filePath: string, maxBytes: number): Promise<PathText> {
  const { platform } = runtime;
  const { token, userId } = await platform.account();
  let rows: ItemRow[];
  try {
    rows = await itemsByPath(token, chatId, filePath, userId);
  } catch (error) {
    if (error instanceof AppFileError && error.code === 'failed') return { state: 'unavailable' };
    throw error;
  }
  const found = rows.filter((row) => row.kind !== 'folder');
  if (found.length === 0) {
    if (rows.length > 0) throw notAFile(rows[0]!);
    return { state: 'missing' };
  }
  if (found.length > 1) throw new AppFileError('ambiguous', `More than one file is at ${filePath}`);
  const row = found[0]!;
  // The door answers this chat's rows only; one of another chat is not this one's file, whatever answered it.
  if (row.chat_id !== chatId) return { state: 'missing' };
  const render = appPathTextResult(row, maxBytes);
  return row.kind !== 'file'
    ? readLiveAppPath(platform, token, row, render)
    : readStoredAppPath(platform, row, chatId, maxBytes, render);
}

function appPathTextResult(row: ItemRow, maxBytes: number) {
  const entry = entryOf(row);
  // Over the limit: its size only, as `files.readText` says it (`binary` is not known without reading it).
  const tooLarge = (size: number): PathText => ({ state: 'ready', entry: { ...entry, size }, content: '', truncated: true, totalSize: size });
  const ready = (text: { text: string; exact?: boolean } | null, size: number): PathText => size > maxBytes ? tooLarge(size)
    : { state: 'ready', entry: { ...entry, size }, content: text?.text ?? '', ...(text ? { exact: text.exact ?? true } : { binary: true as const }), truncated: false, totalSize: size };
  return { tooLarge, ready };
}

function appPathReadRefused(): AppFileError {
  return new AppFileError('denied', 'This account may not read this file');
}

async function readLiveAppPath(
  platform: FilesPlatform, token: string, row: ItemRow, render: ReturnType<typeof appPathTextResult>,
): Promise<PathText> {
  // A live document: its text as the file service has it now, as a download's and an agent's read are.
  try {
    const text = await readDocumentText({ filesUrl: platform.filesUrl, fetch }, token, row.id, null);
    return render.ready({ text }, new TextEncoder().encode(text).byteLength);
  } catch (error) {
    if (error instanceof ChatFolderReadError && error.status === 404) return { state: 'missing' };
    // The file service refusing this account is a refusal, never a read to try again.
    if (error instanceof ChatFolderReadError && (error.status === 401 || error.status === 403)) throw appPathReadRefused();
    return { state: 'unavailable' };
  }
}

async function readStoredAppPath(
  platform: FilesPlatform, row: ItemRow, chatId: string, maxBytes: number, render: ReturnType<typeof appPathTextResult>,
): Promise<PathText> {
  if ((row.size_bytes ?? 0) > maxBytes) return render.tooLarge(row.size_bytes ?? 0);
  let file: ResolvedFile | null | undefined;
  try {
    file = await platform.resolveFile?.({ id: row.id }, null, {});
  } catch (error) {
    if (error instanceof AppFileError && error.code !== 'failed') throw error;
    if (error instanceof FileReadRevokedError && error.reason === 'access') throw appPathReadRefused();
    return { state: 'unavailable' };
  }
  if (!file) return { state: 'unavailable' };
  // No bytes in the store for it yet (an upload not finished); deleted or a temporary copy cleared: no content any more.
  if (file.status === 'missing') return { state: 'unprepared' };
  if (file.status !== 'ready') return { state: 'missing' };
  return readAppStoredPathContent(file, row, chatId, maxBytes, render);
}

async function readAppStoredPathContent(
  file: FileHandle, row: ItemRow, chatId: string, maxBytes: number, render: ReturnType<typeof appPathTextResult>,
): Promise<PathText> {
  try {
    if (file.revision.chat_id && file.revision.chat_id !== chatId) return { state: 'missing' };
    if (file.revision.source === 'local' && file.revision.host_online === false) return { state: 'unavailable' };
    // The row may not say its size: the revision does, before a byte is read.
    if (file.revision.size_bytes > maxBytes) return render.tooLarge(file.revision.size_bytes);
    const bytes = new Uint8Array(await (await fileBlob(file)).arrayBuffer());
    return render.ready(workspaceFileText(row.filename, bytes), bytes.byteLength);
  } catch (error) {
    // Gone between asking and reading: as the metadata would have said. Access withdrawn meanwhile: refused.
    if (error instanceof MissingFileObjectError) return { state: 'unprepared' };
    if (isFileIntegrityError(error)) throw integrityRefusal(error);
    if (error instanceof FileReadRevokedError) {
      if (error.reason === 'access' || error.reason === 'revision') throw new AppFileError('denied', 'Access to this file changed while it was read');
      return { state: 'missing' };
    }
    return { state: 'unavailable' };
  } finally {
    await file.dispose();
  }
}

async function appFileDownloadSource(runtime: AppFileRuntime, surface: FileSurface, args: { ref: ChatFileRef }): Promise<DownloadSource> {
  const { platform } = runtime;
  // The current version is the database's to say; its bytes are read here first when this machine keeps them (`fileFor`).
  const { token, userId } = await platform.account();
  const row = await readableAppFile(runtime, surface, { token, userId }, args.ref, 'saving');
  const name = savedFileName({ name: row.filename, contentType: row.content_type });
  if (row.kind === 'file') return { name, kind: 'file', file: (await resolveAppFileHandle(runtime, surface, { id: row.id }, row.version))! };
  try {
    return { name, kind: 'text', text: await readDocumentText({ filesUrl: platform.filesUrl, fetch }, token, row.id, surface.asAgent) };
  } catch (error) {
    throw new AppFileError(error instanceof ChatFolderReadError && error.status === 404 ? 'not-found' : 'failed', `${row.filename} could not be read from the file service: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * Who is in a chat (摩擦单 F36): what `getContext().chat.members` carries for the chat a page is drawn for, and
 * `gugu.chats.members` for any chat — as the person, or the agent a page or a program's call works for (`asAgent`).
 */
async function appFileChatMembers(runtime: AppFileRuntime, chatId: string, as: { asAgent?: string | null } = {}): Promise<ChatMember[]> {
  const { platform } = runtime;
  const { token } = await platform.account();
  return membersOfChat(token, chatId, platform, as.asAgent ?? null);
}

/**
 * `gugu.chats.list()`: the chats whoever reads is in — the person, or the agent (`asAgent`) — through the door an
 * agent's `message_conversations` takes (`list_my_chats_as`, by the reader's own member rows), most recent first. Its
 * old 1:1 'ai' chats are no `ExtensionChat` and are left out.
 */
async function appFileChats(runtime: AppFileRuntime, as: { asAgent?: string | null } = {}): Promise<AppChat[]> {
  const { platform } = runtime;
  const { token, userId } = await platform.account();
  const reader = as.asAgent ?? userId;
  const { data, error }: PostgrestSingleResponse<unknown> = await chatClient(token).rpc('list_my_chats_as', { p_as_user_id: reader });
  if (error) throw new AppFileError('failed', error.message);
  type Row = { chat_id: string; kind: string; name: string | null; last_message_at: string | null };
  const rows = ((data as Row[] | null) ?? []).filter((row): row is Row & { kind: AppChat['kind'] } => ['group', 'topic', 'dm'].includes(row.kind));
  const peers = await peerNamesOf(token, rows.filter((row) => row.kind === 'dm').map((row) => row.chat_id), reader, platform.identities);
  return rows.map((row) => ({
    id: row.chat_id,
    // A private chat with an agent keeps its name from when it was made (gugu-supabase 20260626114009): the one left
    // when that agent is gone.
    name: (row.kind === 'dm' ? peers.get(row.chat_id) || row.name : row.name) ?? '',
    kind: row.kind,
    lastMessageAt: row.last_message_at,
  }));
}

/** A chat as `getContext().chat` carries it (`extensionChatOf`), read as this person. */
async function appFileChat(runtime: AppFileRuntime, chatId: string): Promise<ExtensionChat | null> {
  const { platform } = runtime;
  const { token, userId } = await platform.account();
  return extensionChatOf(token, chatId, userId, platform);
}

/**
 * 「用 X 打开」: which file, in which chat — gated like saving it. Who opens it is the host's to work out from the
 * claims (file-openers.ts `chooseOpener`).
 */
async function appFileOpenTarget(runtime: AppFileRuntime, surface: FileSurface, args: { ref: ChatFileRef }): Promise<{ chatId: string; itemId: string; name: string; typedName: string; file: ChatPeekFile; opening?: PreparedChatFile }> {
  const { platform } = runtime;
  const { token, userId } = await platform.account();
  // The later open needs this same sync identity. Read it with the authorization, before the guest starts.
  const [target] = await Promise.all([
    // Stamp the authorization when it arrives; a slow identity lookup must not extend its lifetime.
    readableAppFile(runtime, surface, { token, userId }, args.ref, 'opening').then((row) => ({
      chatId: row.chat_id, itemId: row.id, name: row.filename,
      typedName: typedFileName({ name: row.filename, contentType: row.content_type }),
      file: { document: row.kind === 'document', contentType: row.content_type, version: row.version, size: row.size_bytes ?? 0 },
      ...prepareAppFileOpening(runtime, row, surface.asAgent ?? userId, surface.asAgent ?? null),
    })),
    appFileReaderName(runtime, token, surface.asAgent ?? userId),
  ]);
  return target;
}

/**
 * `files.forward`: what the forward page sends — each file read as a download reads it (the page's own file, or
 * `files:read`: forwarding a reference gives no one more than reading it does), all of one chat, each at its
 * current version.
 */
async function appFileForwardTargets(runtime: AppFileRuntime, surface: FileSurface, args: { refs: ChatFileRef[] }): Promise<AppForwardFilesDetail> {
  const { platform } = runtime;
  if (args.refs.length === 0) throw new AppFileError('invalid', 'files.forward(files): give one file or more');
  const { token, userId } = await platform.account();
  // The version sent is the current one, as the database says: this device's records know only the versions it keeps.
  const files = await Promise.all(args.refs.map(async (ref) => {
    const row = await readableAppFile(runtime, surface, { token, userId }, ref, 'forwarding');
    return { chatId: row.chat_id, itemId: row.id, version: row.version, name: row.filename, document: row.kind === 'document' };
  }));
  const chatId = files[0]!.chatId;
  if (files.some((file) => file.chatId !== chatId)) throw new AppFileError('invalid', 'files.forward(files): the files are of one chat');
  return { chatId, files: files.map(({ chatId: _chat, ...file }) => file) };
}

/**
 * `gugu.showMessage`: which chat `id` is a message of — any chat the person is in, wherever the page is. Read with
 * the person's own token, so a message they cannot see is not there either. What comes back goes to what shows the
 * chat (it opens that chat, scrolled to the message), never to the page.
 */
async function appFileMessageToShow(runtime: AppFileRuntime, args: { id: string }): Promise<AppShowMessageDetail> {
  const { platform } = runtime;
  const { token } = await platform.account();
  const messageId = String(args?.id ?? '');
  if (!UUID.test(messageId)) throw new AppFileError('invalid', "Say which message: its id, as a file's sourceMessageIds gives it");
  const { data, error } = await chatClient(token).from('messages').select('id, chat_id').eq('id', messageId).maybeSingle();
  if (error) throw new AppFileError('failed', error.message);
  if (!data) throw new AppFileError('not-found', 'No such message in a chat you are in');
  return { chatId: (data as { chat_id: string }).chat_id, messageId };
}

export type AppFiles = ReturnType<typeof createAppFiles>;
