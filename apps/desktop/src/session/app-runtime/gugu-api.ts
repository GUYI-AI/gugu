import type { AppFileEntry, AppFileRef, AppFileText, AppFolderRules, AppPlace } from '@shared/extensions/app-runtime-protocol';
import type { AppBoundSchedules, AppScheduleReceipt } from '@shared/extensions/bound-schedules';
import type {
  ExtensionAgentCard, ExtensionDeviceCard, ExtensionAgentHistoryPage, ExtensionAgentView, ExtensionAppState, ExtensionFileChangeBatch, ExtensionHostContext, ExtensionMember, ExtensionPageFrom,
} from '@shared/extensions/bridge-protocol';
import type { AppSessionIndex, AppSessionIndexOptions, AppSessionRead, AppSessionReadOptions } from '@shared/extensions/app-sessions';
import type { AppSurfaceBounds, AppSurfaceEvent, AppSurfaceScreen, AppSurfaceUpdate } from '@shared/extensions/app-surface';
import type { ProjectionFrame, ProjectionInput, ProjectionInputOutcome } from '@shared/extensions/projection-protocol';
import type { ProjectionPresentation } from '@shared/extensions/projection-presentation';
import type { SessionAppPageFilePayload } from '@shared/extensions/session-app-page-files';
import type { SessionAppPagePresentation } from '@shared/extensions/session-app-page-protocol';
import type { AppBoundList, AppBoundRead, AppUnreadBinding } from '@shared/extensions/unread-binding';

/**
 * `window.gugu` as an App calls it, every member on every host: its signature, the words the App guide gives it and the API
 * it came in (`@since`; none: every API a manifest may still declare has it). The guide's call tables (docs/guides/apps) are
 * written from here, with what a call needs read off its `BRIDGE_VERBS` row; `create-gugu.ts` builds the object. A member
 * the object has and this does not, or this without words, turns appGuideApi.test.ts red. `@internal`: not for an App to call.
 */

type Place = AppPlace;
type FileRef = AppFileRef;
type Entry = AppFileEntry;
type Context = ExtensionHostContext;
type Off = () => void;
type Box = { x: number; y: number; width: number; height: number };
type Progress = { onProgress?: (done: number, total: number) => void; signal?: AbortSignal };
type MenuItem =
  | { id: string; label: string; enabled?: boolean; checked?: boolean; danger?: boolean; title?: string; person?: string; program?: string; fold?: true; alone?: string; hotkey?: string; items?: MenuItem[] }
  | { type: 'separator' };
type Selection = { places?: { at: Record<string, string>; label?: string }[]; text?: string; code?: boolean };
type Ref = { file: FileRef; at?: Record<string, unknown>; label?: string };
type Target = { chat: string } | { chat: string; member: string } | { agent: string } | { new: true } | { binding: string };
type Spawn = { chat: string; cwd?: string; title?: string; harness?: string; model?: string; transport?: 'acp' | 'pty'; device?: string };
type Json = Record<string, unknown>;

export interface GuguFiles {
  /** A file, live. `readOnly: true`: without taking part. */
  open(file: FileRef, options?: { readOnly?: boolean }): Promise<GuguTextFile | GuguJsonFile | GuguBinaryFile>;
  /** Everything in the place, or one folder: `folder` a path, an id or its entry, `''` the top. A chat also takes `kind: 'folder'`, a piece of a `name`, and `limit` (1–1000) with `offset`, newest change first. A working copy lists one folder at a time. */
  list(place: Place & { folder?: string | Entry; kind?: 'folder'; name?: string; limit?: number; offset?: number }): Promise<Entry[]>;
  /** A new file: text, or an object for `.json`. A taken name gets ` (2)`; `ifExists: 'use'` (API 39) answers the file already there. */
  create(at: Place & { name: string; folder?: string | Entry }, content: string | object, options?: { sourceMessageIds?: string[]; ifExists?: 'use'; readOnly?: boolean }): Promise<Entry>;
  /** A new name in the same folder; in a working copy a path moves it. */
  rename(file: FileRef, name: string): Promise<Entry>;
  /** Into another folder, renamed too when `name` is given. */
  move(file: FileRef, to: { folder?: string | Entry; name?: string }): Promise<Entry>;
  /** A file, or a folder with all in it. */
  remove(file: FileRef): Promise<void>;
  /** A folder, with the ones above it; one already there is answered. */
  mkdir(at: Place & { path: string }): Promise<Entry>;
  /** A writable copy, beside it unless `folder` says. @since 71 */
  copy(file: FileRef, options?: { name?: string; folder?: string }): Promise<Entry>;
  /** New content for the same file. A chat's file needs `expectedUpdatedAt: entry.updatedAt`. */
  replace(file: FileRef, content: Blob, options?: { expectedUpdatedAt?: string }): Promise<Entry>;
  /** No `file`: the person picks, in a click or key (`[]`: none). A `File`, a named `Blob` or a list: no click needed. `keep`, `readOnly`: the chat's copies. A working copy takes `replace`, `onProgress` and `signal`. */
  upload(place: Place & { folder?: string | Entry }, file?: Blob | Blob[], options?: { sourceMessageIds?: string[]; keep?: 'temporary' | 'permanent'; readOnly?: boolean; replace?: boolean } & Progress): Promise<Entry[]>;
  /** The save dialog. One: `true` once saved. Several: how many. A working copy's folder is saved whole. */
  download(files: FileRef | FileRef[], options?: Progress): Promise<boolean | number>;
  /** gugu's forward page; what is sent, and to whom, is the person's. */
  forward(files: FileRef | FileRef[], options?: Progress): Promise<void>;
  /** The file in the App the person uses for it. */
  openWith(file: FileRef | { workspace: string; folder: string }, options?: { ask?: boolean; at?: Record<string, string>; peek?: boolean; tab?: string; intent?: 'navigate' | 'newTab' | 'beside'; among?: Entry[]; origin?: Box }): Promise<void>;
  /** Across every chat the reader is in: `query` a piece of the path, `suffixes` like `['.md']`, `limit` 1–200 (50). Entries add `chatName`. */
  search(options?: { query?: string; suffixes?: string[]; limit?: number }): Promise<Entry[]>;
  /** What this person opened last, with `openedAt`. */
  recent(options?: { limit?: number }): Promise<Entry[]>;
  /** Whether the reader may delete each, in order: ask as a menu opens, or before deleting several. */
  canDelete(files: FileRef | FileRef[]): Promise<boolean[]>;
  /** How long the cloud copy of the person's own upload stays. */
  keep(files: FileRef | FileRef[], how: 'temporary' | 'permanent'): Promise<{ changed: number }>;
  /** Whether the person sees App data in that chat's folder; with `showAppData`, set it. */
  viewPreferences(place: { chat: string }, options?: { showAppData?: boolean }): Promise<{ showAppData: boolean }>;
  /** A chat: `{ kind: 'entries', entries, gone }`. A working copy (`folder`: below it only; `id`: one file): `{ kind: 'changes', changes }`, or `{ kind: 'resync' }`: read again. */
  onChanged(place: Place & { folder?: string; id?: string }, handler: (change: ExtensionFileChangeBatch) => void): Off;
  /** A text whole: up to 20 MiB, or `maxBytes` (at most 100 MiB). `onProgress` on a page. */
  readText(file: FileRef, options?: { maxBytes?: number; onProgress?: (done: number, total: number) => void }): Promise<AppFileText>;
  /** Saves over what `readText` read. */
  writeText(file: FileRef, text: string): Promise<{ entry: Entry }>;
  /** Whether it is there now. */
  exists(file: FileRef): Promise<boolean>;
  /** Unsaved edits, kept on the file's machine for after a crash: no `text` reads them, `null` drops them. `base`: the file's text they were typed against. */
  draft(file: FileRef, text?: string | null, options?: { base?: string }): Promise<string | null>;
  /** The same edits with that text (`base: null` where the writer gave none). @since 86 */
  draftWithBase(file: FileRef): Promise<{ text: string; base: string | null } | null>;
  /** Shows it in this computer's file manager. */
  reveal(file: FileRef): Promise<void>;
  /** The programs of this computer a working copy's folder can open in. */
  openInApps(): Promise<{ id: string; label: string }[]>;
  /** Opens a folder in one of them; `{ workspace, id: '.' }` the whole working copy. A file's programs are gugu's own rows in `showContextMenu` with that file. */
  openIn(folder: FileRef, app: string): Promise<void>;
  /** Whether a terminal can open in a chat's mounted folder: `{ ok: false, reason }` why not; `null`: not offered here. @since 80 */
  terminalOffer(place: { workspace: string }): Promise<{ ok: true } | { ok: false; reason: string } | null>;
  /** gugu's terminal, in that folder. @since 80 */
  openTerminal(place: { workspace: string }): Promise<void>;
  /** gugu's selection menu (Copy, Cite, Comment) over a selection in an opened file; `null` takes it away. `rect` in CSS px. @since 60 */
  showSelection(selection: (Selection & { file: FileRef; rect: Box }) | null): void;
  /** gugu's selection bar with your own buttons, over what the page picked or edits (`rect`; `null`: docked at the bottom), in place of the selection menu; a press calls `onPress(id)`; `null` takes it away. `icon` is a `<gugu-icon>` name. @since 83 */
  showSelectionBar(bar: { rect: Box | null; items: ({ id: string; label?: string; icon?: string; title?: string; shortcut?: string; divided?: boolean } | { text: string })[]; onPress(id: string): void } | null): void;
  /** The folder's rules. @since 74 */
  rules(place: { chat: string }): Promise<AppFolderRules>;
  /** Replaces the whole text; `''` ends them. `revision`: the one `rules` answered. @since 74 */
  setRules(place: { chat: string }, rules: string, options?: { revision?: number }): Promise<AppFolderRules>;
}

/** What every live file has. */
interface GuguLiveFile {
  /** The file's entry. */
  readonly entry: Entry;
  /** Whether it can be changed here. */
  readonly readOnly: boolean;
  /** In bytes. */
  readonly size: number;
  /** `online`; `offline`: keep editing, it is sent when back; `gone`: deleted, or no longer yours to read. */
  readonly status: 'online' | 'offline' | 'gone';
  /** Whether the server has everything. */
  readonly saved: boolean;
  /** Who else has it open. */
  readonly presence: GuguPresence;
  /** Its content as UTF-8; JSON indented by two. */
  bytes(): Promise<Uint8Array>;
  /** The same, as a Blob. */
  blob(): Promise<Blob>;
  /** Any change, yours too (`local`). Text adds `delta`: retain, insert, delete. */
  onChange(handler: (change: { local: boolean; delta?: unknown[]; entry?: true }) => void): Off;
  /** `status` or `saved` moved. */
  onStatus(handler: (status: 'online' | 'offline' | 'gone') => void): Off;
  /** `too-large`: your change was undone, tell the person. `rate-limited`: it is sent again by itself. */
  onRefused(handler: (refused: { reason: 'too-large' | 'rate-limited' }) => void): Off;
  /** Lets go of this handle and its handlers. */
  close(): void;
}

interface GuguPresence {
  /** Me, as the server says: `userId` (`user:<uuid>`), `name`, `color`, and my `state`. */
  readonly self: { userId: string; name: string; color: string; state: unknown };
  /** Everyone else with the file open, one row a person (the page they moved in last). Your own other pages (another window) are you, not here. */
  readonly others: { id: string; userId: string; name: string; color: string; state: unknown }[];
  /** Mine, shared at once and never saved; the latest arrives. `null`: none. */
  set(state: unknown): void;
  /** Someone came, went or moved. */
  onChange(handler: (others: GuguPresence['others']) => void): Off;
}

/** The verbs of shared text: a text file's, and a JSON file's text field's. */
interface GuguText {
  /** The whole text. */
  readonly text: string;
  /** Its length. */
  readonly length: number;
  /** Puts `text` in at `index`. */
  insert(index: number, text: string): void;
  /** Takes `length` letters out at `index`. */
  delete(index: number, length: number): void;
  /** Puts `next` in place of the one `old` there is. None: `content-changed`; several: `ambiguous`. */
  edit(old: string, next: string): void;
  /** The text as read now, to write back from with `applyFrom`. */
  snapshot(): { text: string };
  /** Lands only what changed from `snapshot` to `next`; what others typed since stays. */
  applyFrom(snapshot: { text: string }, next: string): void;
  /** A place that follows the letters; `assoc: -1` keeps to the letter before it. */
  anchor(index: number, assoc?: -1 | 1): string;
  /** Where an anchor is now; `null` once the file was rebuilt. */
  resolve(anchor: string): number | null;
}

interface GuguTextFile extends GuguLiveFile, GuguText {
  /** `text`. */
  readonly type: 'text';
}

interface GuguJsonFile extends GuguLiveFile {
  /** `json`. */
  readonly type: 'json';
  /** The file's object, live: read it, write it, spread it. */
  readonly data: Json;
  /** Several writes as one change. */
  transact(fn: () => void): void;
  /** A plain copy; `structuredClone(f.data)` throws. */
  toJSON(): Json;
  /** The file as an agent reads it, indented by two. */
  readonly text: string;
  /** Changes it as an agent does, by its text; it stays an object. */
  edit(old: string, next: string): void;
  /** A `gugu.text` field as a text handle, to bind or edit. It follows the field; `gone` once the field is. */
  textAt(path: (string | number)[]): GuguText;
}

interface GuguBinaryFile {
  /** `binary`. */
  readonly type: 'binary';
  /** The file's entry. */
  readonly entry: Entry;
  /** Always `true`: new content goes in with `files.replace`. */
  readonly readOnly: true;
  /** In bytes; `null` on another machine until the first read. */
  readonly size: number | null;
  /** All of it. */
  bytes(): Promise<Uint8Array>;
  /** All of it, for `URL.createObjectURL`. */
  blob(): Promise<Blob>;
  /** A stretch of a large file; `length` 512 KB unless you say. A file over 1 MiB or in a working copy has it. */
  read?(offset?: number, length?: number): Promise<Uint8Array>;
  /** Lets go of it. */
  close(): void;
}

interface GuguNavigation {
  /** Back or forward in this tab's history; whether it moved. `getContext().navigation` says what it can. @since 30 */
  go(delta: -1 | 1): Promise<boolean>;
  /** The phone's Back is your own step (a folder up) until the answer is called. A computer never calls it. */
  onBack(handler: () => void): Promise<() => Promise<void>>;
}

interface GuguModal {
  /** Your page in gugu's dialog: what it was closed with, or `null` when the person cancelled. It reads `data` as `getContext().modal.data`. */
  open(options: { entry: string; title: string; size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl'; data?: unknown }): Promise<unknown>;
  /** On the dialog's page: closes it with a result. */
  close(result?: unknown): Promise<void>;
}

interface GuguClipboard {
  /** Onto the person's clipboard. */
  writeText(text: string): Promise<void>;
}

interface GuguBind {
  /** A textarea, an input or a view you draw, kept equal to the text while several people type. The answer unbinds. */
  text(view: HTMLTextAreaElement | HTMLInputElement | { element: HTMLElement; read(): string; render(text: string, selection?: { anchor: number; head: number }): void; selection(): { anchor: number; head: number } | null }, file: GuguText): Off;
  /** A CodeMirror view from `gugu.codemirror()`: the text, others' cursors, undo of your own typing only. */
  codemirror(view: unknown, file: GuguText): Off;
}

interface GuguChats {
  /** The chats the reader is in, last spoken first; a private chat's `name` is the other one's. */
  list(): Promise<{ chats: { id: string; name: string; kind: 'group' | 'topic' | 'dm'; lastMessageAt: string | null }[] }>;
  /** The people and agents in one. */
  members(options: { chat: string }): Promise<{ members: ExtensionMember[] }>;
}

type Messages = {
  messages: { id: string; seq: number; chat: string; thread: string | null; sender: { id: string; name: string } | null; text: string; contentType: string; createdAt: string; refs: { file: string; at?: Record<string, string> }[] }[];
  next: number | null;
};
interface GuguMessages {
  /** A chat's timeline, newest first; `thread`, its first message's id: that thread alone. */
  history(options: { chat: string; thread?: string; before?: number; limit?: number }): Promise<Messages>;
  /** The messages holding `query` or citing `file`, threads too, newest first. Give one of the two. */
  search(options: { chat: string; query?: string; file?: Entry | string; before?: number; limit?: number }): Promise<Messages>;
}

interface GuguPrompts {
  /** The person's prompts, and Apps' as they see them (their own version: `state: "modified"`). @since 34 */
  list(options?: { query?: string }): Promise<unknown>;
  /** A new one, or a change to `id`. @since 34 */
  save(prompt: { id?: string; title: string; prompt: string }): Promise<unknown>;
  /** Deletes it; the person gets an undo. @since 34 */
  delete(id: string): Promise<unknown>;
}

type Answer = { status: number; data: unknown; headers: Record<string, string> };
interface GuguCredentials {
  /** A GET with the person's credential. @since 61 */
  read(site: string, url: string, options?: { headers?: Record<string, string> }): Promise<Answer>;
  /** `POST`, `PUT`, `PATCH` or `DELETE`. A body that is not a string goes as JSON. @since 61 */
  write(site: string, method: string, url: string, body?: unknown, options?: { headers?: Record<string, string> }): Promise<Answer>;
  /** gugu's dialog to pick or save the credential. `hint` (≤ 120 characters): what to save; `help`: the https page that makes one. @since 65 */
  choose(site: string, options?: { hint?: string; help?: string }): Promise<{ chosen: boolean }>;
}

interface GuguCloud {
  /** What your database function returns. Over GET: it must be STABLE or IMMUTABLE. @since 31 */
  read(name: string, args?: Json): Promise<unknown>;
  /** A function that writes. On a page in a click or key; in a program for the calling agent. @since 31 */
  write(name: string, args?: Json): Promise<unknown>;
  /** A broadcast on your topic: `{ payload }`, or `{ subscribed: true }` each time it is (re)joined: read again then. @since 31 */
  on(topic: string, event: string, handler: (heard: { subscribed: true } | { payload: Json }) => void): Off;
}

interface GuguAccount {
  /** A small value your App keeps in the person's account: the same on all their computers. `null`: none. @since 91 */
  get(key: string): Promise<unknown>;
  /** Keeps a JSON value; `null` removes it. A key is letters, digits, `.`, `_`, `-`, up to 64; a value 4 KB, all of them 16 KB. @since 91 */
  set(key: string, value: unknown): Promise<void>;
  /** The value now, then after each change made on any computer, and again after a reconnect if it moved. @since 91 */
  watch(key: string, handler: (value: unknown) => void): Off;
}

interface GuguSessions {
  /** The sessions recorded on a machine: the command line's, and those gugu runs there. */
  index(options?: AppSessionIndexOptions): Promise<AppSessionIndex>;
  /** What was said in one; `view: 'context'`: the files it had loaded. */
  read(options: AppSessionReadOptions): Promise<AppSessionRead>;
}

interface GuguBindings {
  /** `bound` with an opaque `handle`, or `unbound`; `actions` are the granted ones. @since 37 */
  get(name: string): Promise<AppUnreadBinding>;
  /** One folder of its files by path (`''` the top; none: all). @since 40 */
  list(name: string, options?: { folder?: string }): Promise<AppBoundList>;
  /** One file's text by path, up to 20 MiB. @since 40 */
  read(name: string, path: string): Promise<AppBoundRead>;
  /** That agent's schedules. @since 43 */
  schedules(name: string): Promise<AppBoundSchedules>;
  /** Makes or changes one. @since 43 */
  controlSchedule(name: string, change: { operationId: string; op: 'register' | 'update' | 'pause' | 'resume' | 'remove'; scheduleId?: string; revision?: string; title?: string; prompt?: string; at?: string; cron?: string; tz?: string }): Promise<AppScheduleReceipt>;
  /** They changed: list again. @since 43 */
  onSchedulesChanged(name: string, handler: (change: { name: string }) => void): Off;
}

interface GuguPageLease {
  /** What `pages.mount` takes. */
  readonly id: string;
  /** The page's title when lent. */
  readonly title: string;
  /** Its address when lent. */
  readonly url: string;
  /** A browser protocol command, inside a live call of the task. */
  send(method: string, params?: Json, sessionId?: string): Promise<unknown>;
  /** Setting the connection up outside a call: a fixed few commands. */
  maintain(method: string, params?: Json, sessionId?: string): Promise<unknown>;
  /** Protocol events. They carry no call. */
  onMessage(handler: (method: string, params: Json, sessionId?: string) => void): Off;
  /** The lease ended, and why. */
  onClose(handler: (reason: string) => void): Off;
  /** The bytes of chat files an agent handed this call, for a page's file input. */
  filePayloads(files: { file: string }[]): Promise<SessionAppPageFilePayload[]>;
  /** Where the page is on the screen; `null`: not shown. */
  presentation(): Promise<SessionAppPagePresentation | null>;
  /** It moved, zoomed, showed or hid. */
  onPresentation(handler: (value: SessionAppPagePresentation | null) => void): Off;
  /** Releases keys, buttons and control. `page: true` (API 78), in a call: closes the page's tab too. */
  close(options?: { page?: boolean }): Promise<void>;
}

export interface GuguPages {
  /** The calling task's browser page, opened at `url` when given. `tab` (API 79): that tab of it, by its id in this task. @since 36 */
  acquire(options?: { url?: string; tab?: string }): Promise<GuguPageLease>;
  /** Draws a leased page inside your element; clicks go to the real page. @since 36 */
  mount(element: HTMLElement, id: string, options?: { error?(error: unknown): void }): Promise<{ close(): Promise<void> }>;
}

interface GuguProjectionDriver {
  /** One input, done or undone by the time it resolves. */
  input(input: ProjectionInput, context: { signal: AbortSignal; viewer: string; frame: { sequence: number; width: number; height: number } }): Promise<ProjectionInputOutcome | void>;
  /** Releases what that viewer held. */
  disconnect(viewer: string): Promise<void>;
  /** Publish a picture now. */
  refresh(): void | Promise<void>;
  /** Stop capturing and taking input. */
  close(): void | Promise<void>;
}

interface GuguProjectionSource {
  /** What `projection.mount` takes. */
  readonly id: string;
  /** A picture: base64 PNG, JPEG or WebP; `width` and `height` are the input's coordinates. Answers its sequence. */
  publish(frame: Omit<ProjectionFrame, 'sequence'>): Promise<number>;
  /** The pointer, the target's name and what is being done, over the picture that shows; `null`: nothing. @since 58 */
  present(presentation: ProjectionPresentation | null): Promise<void>;
  /** Ends it. */
  close(): Promise<void>;
}

interface GuguProjectionView {
  /** Takes the viewer away. */
  close(): Promise<void>;
  /** Text the person typed that was not sent, or not confirmed. */
  pendingText(): { id: number; text: string; state: 'not-sent' | 'unconfirmed'; reason?: string }[];
  /** Lets one go. */
  discardPendingText(id: number): void;
}

export interface GuguProjection {
  /** In a task's call: a picture and input resource of that task. */
  create(driver: GuguProjectionDriver): Promise<GuguProjectionSource>;
  /** Draws it in your element and takes input there. */
  mount(element: HTMLElement, id: string, options?: { state?(state: string, reason?: string): void; error?(error: unknown): void; painted?(frame: { sequence: number; width: number; height: number } | null): void }): Promise<GuguProjectionView>;
}

interface GuguSurface {
  /** Its id. */
  readonly id: string;
  /** `false`: opening answers before anything shows. */
  readonly shown: false;
  /** Moves it, shows or hides it, or hands it new `data`. */
  update(update: AppSurfaceUpdate): Promise<void>;
  /** It showed or hid, its page posted, or it closed. */
  onEvent(handler: (event: AppSurfaceEvent) => void): Off;
  /** Takes it away. */
  close(): Promise<void>;
}

interface GuguSurfaces {
  /** A page of your bundle floating at `bounds`. @since 36 */
  open(options: { entry: string; bounds: AppSurfaceBounds; data?: unknown; visible?: boolean; decorative?: boolean; relativeTo?: { windowId: string } | null }): Promise<GuguSurface>;
  /** The screen holding a box, in DIP. `windows-screen-pixels` works on Windows only. @since 36 */
  screen(options: { bounds: AppSurfaceBounds; space?: 'screen-dip' | 'windows-screen-pixels' }): Promise<AppSurfaceScreen>;
  /** From the surface's page to the program that opened it. @since 36 */
  post(message: unknown): Promise<void>;
}

export interface GuguApi {
  /** The API this gugu speaks. */
  readonly apiVersion: number;
  /** Where the page is, who works it, and what it may do. */
  getContext(): Promise<Context>;
  /** Theme, language, size, visibility or place changed. */
  onContextChanged(handler: (context: Context) => void): Off;
  /** Shown on your tab, and to an agent that works it. `level: 'hint'`: a note for the author only. */
  reportError(message: string, options?: { level?: 'error' | 'hint' }): Promise<void>;

  /** The tab's title, up to 48 characters; a file's tab shows it on hover. */
  setTabTitle(title: string): Promise<unknown>;
  /** A count (99+ at most; 0 or less: none), a string (a dot) or `null`. */
  setTabBadge(badge: number | string | null): Promise<unknown>;
  /** Your tab holds unsaved edits: a dot, kept open, asked before closing. */
  setTabDirty(tabId: string, dirty: boolean): Promise<unknown>;
  /** A web page in a tab; `external`, on a phone, or outside a chat or session: the system's browser. */
  openBrowserTab(url: string, options?: { external?: boolean }): Promise<unknown>;
  /** A link to a chat, a message, a file, a session or an App. */
  linkTo(target?: { kind: 'chat'; chat: string; message?: string; external?: true } | { kind: 'file'; file: Entry | string; at?: Record<string, unknown>; external?: true } | { kind: 'session'; session: string } | { kind: 'app'; app?: string; tab?: string; path?: string; query?: Record<string, string>; chat?: string; session?: string }): Promise<string>;
  /** Opens such a link. */
  openLink(url: string): Promise<unknown>;
  /** A link into your App, or a pill to your file, was clicked; also the one that opened this page. `file`: an id, or a path in a working copy. */
  onLink(handler: (link: { tab: string; path: string; query: Record<string, string>; file: string | null }) => void): Off;
  /** To your background page; rejects when you have none. */
  sendToBackground(message: unknown): Promise<unknown>;
  /** What the background page broadcast. */
  onBackgroundMessage(handler: (message: unknown) => void): Off;
  /** Puts your App on another of the person's computers, the one of `agent` (`user:<uuid>`) or `device` (`device:<id>`), as a first install there gives it (what they took back or narrowed here does not go with it); nothing is asked. Resolves once it is there; `installed: false`: it had this or a newer version. @since 91 */
  installOn(target: { agent: string } | { device: string }): Promise<{ installed: boolean }>;
  /** To all your live pages; `0` is normal. */
  broadcastToViews(message: unknown): Promise<{ delivered: number }>;
  /** A page's `sendToBackground`; `from` is its context, stamped by gugu. */
  onViewMessage(handler: (message: unknown, from: ExtensionPageFrom) => void): Off;

  /** gugu's menu at `x`, `y`: the picked id, or `null`. `file`: with gugu's own rows for a file you show (API 68). */
  showContextMenu(menu: { x: number; y: number; items: MenuItem[]; file?: Entry; selection?: Selection; place?: { at: Record<string, string> } }): Promise<string | null>;
  /** One of your manifest's `menu` or `toolbar` entries was picked: its id. The pick is a click. */
  onCommand(handler: (id: string) => void): Off;
  /** One line in gugu's toast, up to 80 characters, every 2 s at most, while your page has the focus. @since 44 */
  toast(text: string): Promise<unknown>;
  /** Your message card has drawn its content. @since 64 */
  ready(): Promise<unknown>;

  /** Hands words to someone: a member, an agent, a new agent, or a composer. No `to`: the person picks in gugu's sheet; `preselect` (85), one of their agents, is ticked there when the sheet lists it. */
  dispatch(text: string, options?: {
    to?: Target; draft?: true; refs?: Ref[]; images?: Blob[]; attach?: { file: string }[]; visible?: true;
    offer?: ('chat' | 'agent-in-chat' | 'person-in-chat' | 'my-agent' | 'new-agent')[]; spawn?: Spawn; delivery?: 'queue' | 'defer'; key?: string; arrival?: string; preselect?: string;
  }): Promise<{ to: Target; id?: string; deferred?: boolean } | { cancelled: true }>;
  /** gugu's sheet of the person's own agents, by the computer each is on, in your words. `write`: the `cloud.write` their press does, with the agent's bare id as the argument `agent` names. `unavailable` on a page an agent works. @since 31 */
  pickAgent(ask: { title: string; subject: string; body: string; action: string; search: string; empty: string; preselect?: string; write?: { name: string; args: Json; agent: string } }): Promise<{ agent: string; written?: unknown } | { cancelled: true }>;
  /** Brings a message up in its chat. `not-found`: not in its chat. */
  showMessage(id: string): Promise<unknown>;
  /** Brings a session up, as a click in the task list; `not-found`: not in it. `peek`: beside your page. `orChatWith` (API 66), an agent's id: then its private chat instead. */
  showSession(id: string, options?: { peek?: boolean; orChatWith?: string }): Promise<unknown>;

  /** The agents you may see. `report: true`: `{ agents, devices, unreached, checkedAt }`. A program has it from API 75. */
  listAgents(options?: { report?: boolean }): Promise<ExtensionAgentView[] | Json>;
  /** These agents on this computer changed: list again. */
  onAgentsChanged(handler: (agentIds: readonly string[]) => void): Off;
  /** Stops one on this computer. What it did stays. A program has it from API 84. */
  stopAgent(agentId: string): Promise<unknown>;
  /** One page of what an agent and its person said, oldest first. A program has it from API 84. */
  readAgentHistory(agentId: string, before?: number): Promise<ExtensionAgentHistoryPage>;
  /** What gugu's window shows now. A program has it from API 84. */
  getAppState(): Promise<ExtensionAppState>;
  /** That moved. The same state is not sent twice. */
  onAppStateChanged(handler: (state: ExtensionAppState) => void): Off;

  /** A banner under your App's name; 10 a minute. The same `tag` updates one. `open`: what a click opens, else your own page. A program has it from API 84. */
  notify(banner: { title: string; body?: string; tag?: string; data?: unknown; open?: { session: string; tab?: string } | { chat: string } | { file: FileRef } }): Promise<unknown>;
  /** Yours was clicked: the background page and the page it opened hear it. */
  onNotificationClicked(handler: (click: { tag?: string; data?: unknown }) => void): Off;

  /** The person's computers, this one first. `id` is what `callProgram`'s `device` takes; `screen: false`: a server with no window. @since 91 */
  computers(): Promise<{ id: string; name: string; thisComputer: boolean; online: boolean; screen: boolean }[]>;
  /** A tool of your own program. `device`: on that computer; `server`: one of several programs. A program has it from API 84; its call without `device` is its own program on this computer. */
  callProgram(tool: string, args?: Json, options?: { server?: string; device?: string }): Promise<{ content: unknown[]; structuredContent?: Json; isError?: boolean }>;
  /** Asks the person to let you run these scripts, in gugu's sheet with each one's text. @since 82 */
  approveScripts(scripts: { name: string; script: string }[]): Promise<{ approved: boolean }>;
  /** Runs a script they approved with `bash -s`. `on`: a `device:<id>` or `ssh:<name>`; absent: this computer. @since 82 */
  runScript(script: string, options?: { on?: string }): Promise<{ code: number | null; stdout: string; stderr: string; ended: 'exit' | 'timeout' | 'too-much-output' }>;
  /** Your program said something. After a `tools.js` call: `tools/called`, `{ tool }`. */
  onProgramNotification(handler: (note: { server: string; method: string; params?: unknown }) => void): Off;
  /** A file of your data folder; `null`: none. A program has it from API 84. */
  readData(path: string): Promise<string | null>;
  /** Writes one whole. A program has it from API 84. */
  writeData(path: string, content: string): Promise<unknown>;
  /** What is in a folder of it. A program has it from API 84. */
  listData(dir?: string): Promise<{ path: string; kind: 'file' | 'directory' }[]>;

  /** Text several people type in, as a value in a JSON file. */
  text(initial?: string): { readonly $text: string };
  /** The editor, once: `EditorView`, `basicSetup`, `minimalSetup`, `keymap`, `markdown`, `markdownLanguage`, `json`, and CodeMirror's modules whole. */
  codemirror(): Promise<Json>;
  /** gugu's markdown: `render(element, text, options?)`. */
  markdown(): Promise<{ render(element: HTMLElement, text: string, options?: { density?: 'compact' | 'comfortable'; frontmatter?: boolean; sourceLines?: boolean; trust?: 'chat' | 'document'; file?: Entry }): unknown }>;

  /** "Please pause." or "Please continue." to this page's task, in the person's name. */
  taskMessage(message: { intent: 'pause' | 'continue' }): Promise<void>;
  /** The same call. */
  sessionMessage(message: { intent: 'pause' | 'continue' }): Promise<void>;
  /** Opens your `perSession` tabs beside the calling task; answers their tab kinds. @since 36 */
  showTaskPages(): Promise<unknown>;
  /** A program of your own command: runs `work` as the agent of that request (`request.params._meta`). */
  withCall<T>(meta: Json | undefined, work: () => T): T;

  /** @internal `<gugu-device-picker>` calls it; with `own`, it answers the computer picked, or null. */
  chooseDevice(box: Box & { viewport: number; own?: boolean; value?: string }): Promise<ExtensionDeviceCard | null>;
  /** @internal `<gugu-device-picker own>` draws its value with it. */
  deviceCard(deviceId?: string): Promise<ExtensionDeviceCard | null>;
  /** @internal `<gugu-member-picker>` calls it from its press. */
  chooseMember(chat: string, memberId?: string): Promise<ExtensionMember | null>;
  /** @internal `<gugu-agent-picker>` calls it from its press. */
  chooseAgent(agentId?: string): Promise<ExtensionAgentCard | null>;
  /** @internal `<gugu-agent-picker>` draws its value with it. */
  agentCard(agentId: string): Promise<ExtensionAgentCard | null>;

  readonly files: GuguFiles;
  readonly navigation: GuguNavigation;
  readonly modal: GuguModal;
  readonly clipboard: GuguClipboard;
  readonly bind: GuguBind;
  readonly chats: GuguChats;
  readonly messages: GuguMessages;
  readonly prompts: GuguPrompts;
  readonly credentials: GuguCredentials;
  readonly cloud: GuguCloud;
  readonly account: GuguAccount;
  readonly sessions: GuguSessions;
  readonly bindings: GuguBindings;
  readonly pages: GuguPages;
  readonly projection: GuguProjection;
  readonly surfaces: GuguSurfaces;
}
