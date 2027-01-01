import type { AppFileEntry, AppFileRef, AppPlace } from './app-runtime-protocol';
import { dispatchNeeds, dispatchNeedsGesture } from './app-dispatch-core';
import { transferBudgetFull } from '@gugu/core/cloud/transferBudget';
import type { ExtensionCapability } from './manifest';
import type { AppSurfaceEvent } from './app-surface';
import type { AgentStatusLabel, AgentStatusTone } from '@gugu/core/shared/agentStatusPresentation';

/**
 * The host↔extension bridge — the whole vocabulary an extension has. Its one version
 * number is `EXTENSION_API_VERSION` below.
 *
 * A tab extension only does two things (product spec):把东西画
 * 出来,把用户的动作转达出去. So these verbs are about **content and
 * presentation**, never about lending an extension the host's authority: it can
 * ask the host to do a bounded thing on its behalf, and the host decides how.
 *
 * ⚠️ Every call here is either free (it only concerns the extension's own tab)
 * or gated by exactly one declared capability — which one may follow from what
 * the call names (`dispatch`: its target), never two at once. There is no "and
 * also" call: one that needed two permissions would make the plain-words consent
 * list ("this extension may…") stop describing what actually happens.
 *
 * ❌ This is not an imperative host API. Menus, toolbars and icons are
 * *declared* in the manifest and drawn by the host — an extension that could
 * mutate host chrome at will is the first step toward「宿主即 VSCode」, which the
 * product红线 refuses. Refs #2374.
 */

export const EXTENSION_BRIDGE_CHANNEL = 'gugu-ext:call';
export const EXTENSION_BRIDGE_EVENT_CHANNEL = 'gugu-ext:event';
/**
 * The theme an App page is drawn in, asked synchronously by its preload before the page's first line runs
 * (`GuguHost.theme`): the first paint is then already in gugu's theme. The context that says it arrives after that paint,
 * and a `<webview>`'s own `prefers-color-scheme` is the OS's, whatever its embedder declares (Electron 44, measured
 * 10-10) — a light gugu on a dark Windows flashed every App page dark.
 */
export const EXTENSION_THEME_CHANNEL = 'gugu-ext:theme';
/**
 * The one contract number: what a manifest declares (`apiVersion`, checked in manifest.ts) and what a page reads
 * (`gugu.apiVersion`, `getContext().apiVersion`). Here, not in manifest.ts, so the runtime and the preload read it
 * without the schema. A manifest for an older one is refused with what to do (manifest.ts).
 * 4 (10-15, App 引用 pill): `compose` / `send` name files with `refs`, `about` is gone. 3 still runs (an App passing
 * `about` is told it is gone); the number is what the market picks by, so a client that knows only 3 is handed an
 * App's last version for 3 (`compatOf`: x.y.z cannot tell one Beta from another).
 * 5: tool Apps may omit HTML; the host supplies their settings/status page and declared configuration.
 * 6 (10-19, #7478): `chat:read` / `gugu.messages`. A manifest declaring `chat:read` must say 6 (manifest.ts), so a
 * client that knows only 5 — the 0.2.57 Betas before #7478, which share its x.y.z — is handed the App's last version
 * for 5 (`compatOf` → needs-newer-app) instead of a manifest its schema refuses.
 * 7 (10-19): a link in a session's chat to a working-copy file carries a place (`path#k=v`, the App's `onLink`). An App
 * whose agents cite such links says 7: a client before it opens nothing for them, and is handed the App's last version for 6.
 * 8 (10-20): a manifest may carry `subtitle` (the market's line under the name, manifest.ts). A schema before it refuses
 * the field, and 0.2.57-beta.113.1 / 115.1 (built from #7541) know 7 but not `subtitle` — so an App that writes one says
 * 8, and a client that knows only 7 is handed the App's last version for 7.
 * 9 (10-20): an App-specific page API, retired by 31.
 * 10 (10-23): `gugu.compose(text)` may name no place — the host asks the person where (`ComposeTargetPicker`). An App that
 * leaves it to the host says 10: a client before it refuses the call (`Say where`), and is handed the App's last version for 9.
 * 11: gugu.modal opens a sandboxed App page in the host's window-level dialog shell, on desktop and phone.
 * 12: `platforms` declares the human-facing interface's supported devices. Earlier strict schemas refuse the field,
 * so the market must hand those clients their previous App version. Installed older Apps still run on this client.
 * 13: common resource linkTo/openLink on desktop, phone and programs (generation only).
 * 14 (10-24): a tab's `chatFile` names the file it shows when the App is opened in a chat, so that open and the file opened
 * from the folder are one tab. Earlier strict schemas refuse the field: the market hands those clients the App's last version for 13.
 * 15 (10-25, owner「全部统一」): `gugu.dispatch` (app-dispatch-core.ts) is the one way an App hands something to someone;
 * `compose`, `send`, `messageAgent` and `spawnAgent` are gone (a call to one says where it went, `DISPATCH_GONE`). An App
 * that dispatches says 15, so a client before it is handed the App's last version for 14. The oldest supported stays
 * (manifest.ts): an App that never handed anything to anyone runs as it did.
 * 16 (10-26, owner「根据该页面自己的声明」): a tab's `sideWidth` says how wide its page is beside a chat or a task's
 * conversation. Earlier strict schemas refuse the field: the market hands those clients the App's last version for 15.
 * 17: explicit-device App programs, read-only external session history/context, and dispatch spawn.device.
 */
// 18: explicit App-data create/open options, metadata, per-chat folder preferences and the shared host context menu.
// 19: a chat file's cloud copy kept for a while or until deleted (`files.keep`), and how long it is kept (`entry.keep`).
// 20: several files at once — `files.download([…])` (one folder on the desktop, the share sheet on the phone) and
// `files.keep([…], how)`.
// 21: tools modules receive the real MCP per-call AbortSignal in run(args, call).
// 22 (#987): scoped local projection and input.
// 23: `files.forward(file | files)` — the host's forward page for chat files, sent by reference; file entries expose
// savedName, the host-resolved filename for local copies.
// 24 (App model v2): `description` and `contributes.agentInstructions` are gone; `contributes.instructions` is the App's
// line for agents and `defaultLocale` says what language the base fields are in. The product page is the market's
// `store/` listing (app-listing.ts). No earlier manifest runs here any more (EXTENSION_API_VERSION_MIN_SUPPORTED, owner 10-31).
// 25: `files.canDelete(file | files)`, a page's — whether this person may delete each, asked as a file's menu opens; a listed entry
// no longer carries `canDelete` (answering it for every file held the whole list).
// 26: declared App views in messages, with immutable per-message context and bounded viewport lifetimes.
// 27: pages read members explicitly with chats.members(); context keeps the chat summary without a roster.
// Pages declaring 26 or earlier retain their initial members and roster context updates.
// 29: tools modules are host-confined.
/** Tools modules opt into host confinement from this API. */
export const EXTENSION_TOOL_CONFINEMENT_API_VERSION = 29;
// 30: source-aware page history; navigation.go(-1|1) and context navigation availability.
// 31: `gugu.cloud` (app-cloud-core.ts), an App's own part of the cloud, and `gugu.pickAgent`, the person's pick of one of their agents.
// 32: a person's `getContext().operator` carries their own `guguNumber`.
// 33: a widget's own id (`context.widget.id`) and the message it was first sent in (`originMessageId`); `messageId` is the
// slot's message. Pages declaring 32 or earlier read the original message as `messageId`, as before.
export const EXTENSION_WIDGET_IDENTITY_API_VERSION = 33;
// 34: `contributes.prompts` (the App's prompts in the composer's `/` menu) and `gugu.prompts`, the person's own prompts (`prompts`).
// 35: `contributes.settingsTab`, the App's own tab its settings page links to.
// 36: shared task resources for App-owned capabilities (#1607): task page leases, projection viewers, scoped task
//     messages, authorized file payloads and non-activating App surfaces.
// 37: account-bound, single-conversation unread grants. No content or Agent authority.
// 38: `showContextMenu` rows say `checked`, `danger`, `title` and `person` (a member, drawn as one); long submenus are
//     searchable and a phone opens a submenu in the menu's place. Presentation only: an older host draws plain rows.
// 39: `files.create(place, content, { ifExists: 'use' })` answers the file already at that name instead of making a " (2)";
// an App declaring 39 can rely on it (an older host ignores the option).
// 40 (#1927): the one conversation binding may also declare `files` (`chat:files`: `gugu.bindings.list` / `read`, that
// conversation's chat-folder files, read only) and `draft` (`chat:draft`: `dispatch(text, { draft: true, to: { binding } })`).
// Still no chat id, title, member or message reaches the App.
// 41 (#1925): the binding may also declare `surface` (`chat:surface`) with `contributes.conversationSurface`: the App's main
// page is drawn as the panel beside that conversation, which the host draws natively. `gugu.bindings.surface` /
// `setPanel` / `onSurface` say only whether it is shown, whether the panel is collapsed and the corner the host covers.
// 42 (#1927): when that conversation is the person's private one with an agent of theirs, `resources` (`chat:resources`:
// `gugu.bindings.resources` / `resource` / `onResourcesChanged`) and `resources:write` (`chat:resources:write`:
// `gugu.bindings.save` / `remove`) reach that agent's panel resources, in the domains the binding lists (agent-resources.ts).
// 43 (#1928): when that conversation is the person's private one with an agent of theirs, `schedules` (`chat:schedules`:
// `gugu.bindings.schedules` / `onSchedulesChanged`, that agent's schedules here) and `schedules:control`
// (`chat:schedules:control`: `gugu.bindings.controlSchedule`, idempotent by the caller's operation id, through the host's
// own schedule store). Never the agent's id, its session or the chat.
// 44 (#1925): when that conversation is the person's private chat with their own assistant, the binding may also declare
// `assistant-status` (`assistant:status`: `gugu.assistant.status` / `onChanged`) and `assistant-open` (`assistant:open`:
// `gugu.assistant.open(name, screen)` — one of the host's own screens for it, a closed list — and `advanceSetup`), and
// `assistant-rename` (`assistant:rename`: `gugu.assistant.rename`). The panel's own pages (settings, projects)
// open as one host layer over the App's panel (`app-host-layer.ts`). Any page: `gugu.toast(text)`, the host's toast.
// Withdrawn 12-01 with the assistant's figure: `gugu.assistant.figure` and the `look` screen (no App calls the figure;
// gugu-assistant's customize button now gets an error) and the status `tint` (its bird's colour). The number stays.
// 45 (#1931): `contributes.assistantRules`, the personal assistant's product rules as text/data files the host read.
// 46 (#1925): `contributes.conversationSurface.header: "assistant"` — over that same assistant chat, the host draws the built-in
// assistant page's top row above the conversation (face and name, search, settings gear, expand) from its own data. A click
// on the face and name is told once as `onSurface` → `intent: "profile"`; the gear opens the assistant's settings
// as a host page over the App's panel. One host page at a time there (`app-host-layer.ts`): `panel.hostPage` says one is open.
// Withdrawn 12-01 with the assistant's work ledger: the `work` binding action (`chat:work`), `gugu.bindings.work` /
// `onWorkChanged` / `openWork` / `closeWork`. An installed App that still declares them parses without them (retired-words.ts).
// 47 (#1927): `voice-notes:record` (`chat:voice-notes:record`): `gugu.voiceNote.*` drives the host's voice-note recorder for
// that personal assistant — the host records, uploads and transcribes; the App hears phases and opaque job handles only
// (voice-note-session.ts).
// 48 (#1927): `contributes.conversationSurface.composerActions`: entries in that assistant chat's composer 「+」 the host draws
// and runs on the person's click — a voice note, a draft, or a `page-intent` the page hears once on `bindings.onSurface`
// (composer-actions.ts). No App code runs on that click.
// 49 (phone-binding.ts): the conversation binding on a phone. An App listing `phone` may declare it from 49; the phone binds
// only the product's assistant App, to the account's private chat with its own assistant. `bindings.surface` says the
// layout: `side-panel` (a computer, `panel`) or `phone` (`section`: the layer's section the page fills). What has no phone
// meaning answers `{ state: "unsupported" }`: `setPanel` with `collapsed`, `assistant.open(…, "move")`, `advanceSetup`; and
// `assistant.open(…, "health")` on a computer (the phone's own 健康 page; its data never reaches the App).
// 50 (#1927): what the assistant's own 记忆 pages do that 42 could not (resources-management.ts): a closed `reason` on every
// `unavailable`; 给助理的资料 `upload` (the host's picker) / `createFolder` / `rename` / `removeFolder` (asked first) under
// `resources:write` listing `files`; `voice-notes:manage` (`chat:voice-notes:manage`): `transcribeVoiceNote`,
// `removeVoiceNote` (asked first), `exportVoiceNote` (the host's save dialog); a binding draft's `attach` (files of its
// folder or the agent's resources, by the path or key the App holds).
// Withdrawn 12-01 with the personal assistant (retired-words.ts; an installed App that still declares them parses without
// them and is granted nothing): 42 `resources` / `resources:write` and their `domains`, 44 `gugu.assistant.*` and its
// binding actions, 45 `contributes.assistantRules`, 46 `conversationSurface.header`, the host pages over the App's panel and
// `hostPage`, 47 `gugu.voiceNote.*`, 48 `composerActions`, 49's phone binding (the binding is the desktop's
// again), 50's resource management and voice notes, and every surface `intent`. The rest of API 41's binding panel retired 12-13.
// 51: `showContextMenu` rows say `program` (an id of `files.openInApps`): the row is drawn with that program's icon.
// Presentation only, as 38's hints: an older host draws the label alone.
// 52 (host-links.ts): `contributes.hostLinks`, gugu's own pages an App points at (`library:prompts`, …), drawn by the host
// as entries on the App's host page with the page's own name. Nothing reaches the App and nothing of it runs.
// 53: withdrawn (selected-text annotations from the Files App; its selections are cited instead). The number stays.
// 54: `files.sendSelection`, the preinstalled Files App's Send box beside a selection, into the page's session; 55: the same
// on a chat folder's page, into that chat. Both withdrawn with 60 (the host's selection menu cites instead).
// 56 (ui-entry.ts): `<gugu-file-mark name mime tile>`, a file's icon in its colour, or with `tile` the host's file tile. Presentation
// only, as 51: an older host leaves the element empty, so an App that draws files with it declares 56.
// 57 (`openingViewOf`): `files.openWith(file, { among, origin })` — an image no App claims opens in the host's image
// viewer, paging through `among` (the files shown with it, in the page's order) and opening from `origin` (its picture's
// box in the page). Presentation only, as 51: an older host opens the one image.
// 58: frame-bound, App-owned projection presentation, without granting input or surface authority.
// 59: withdrawn (the preinstalled Files App's `files.annotateSelection`, and with 60 also 54/55's `files.sendSelection`).
// 60 (file-selection.ts): an opened file carries its selection menu (the host's table: Copy · Cite · Comment, wire `send`);
// `files.showSelection({ file, places, text?, code?, rect } | null)` draws it in the page, moved in the same frame; Cite and
// Comment pressed there go to the host in the person's gesture — a draft, or the host's comment box, into the conversation's draft.
// 61 (app-credentials.ts): `permissions.credentials` and `gugu.credentials.read(site, url, options?)` /
// `.write(site, method, url, body?, options?)`: a request the host sends with the saved credential the person picked for the
// App on that website, in the declared header; answers `{ status, data, headers }`. A computer's pages only.
// 62: `showContextMenu` rows say `fold` (rare: the host lays it under 更多 by its one menu rule, menu-table.ts
// @@@menu-order, the destructive last), `alone` (its name when its submenu holds only it and is shown in its place) and
// `hotkey` (the key drawn at the row's end, as host menus do: 'F2', 'Mod+Click'). The host orders and folds; the App only
// says which rows are rare. Presentation only, as 51: an older host draws the rows as given.
// 63 (ui-entry.ts): `<gugu-file-mark folder [open]>`, a folder from the host's file icon set, in currentColor (ui.css gives it
// the set's folder colour). Presentation only, as 51: an older host draws the element as a file by its name.
// 64: `gugu.ready()`, a message's widget page saying its content is drawn. The host keeps the widget's last picture over
// the page until then, so a page started again (scrolled back to, its chat opened again) is never seen loading. An App
// declaring an older version is shown at its first paint, as before.
export const EXTENSION_WIDGET_READY_API_VERSION = 64;
// 65 (app-credentials.ts): `gugu.credentials.choose(site, { hint?, help? })` opens the host's dialog, in the person's click, to
// pick one of their saved credentials for the App on that website or save a new one (`hint`: what to save; `help`: the https
// page that makes one); answers `{ chosen }`. `typeof gugu.credentials.choose` tells an older host.
// 66: `gugu.showSession(id, { orChatWith })`: a session not on this computer or in its task list opens that agent's private
// chat instead (`orChatWith`: the agent's id, as a tool call's `gugu/agent` gives it). From an App surface (the strip over
// another App's window) the call also brings gugu's window forward first, as a banner's click does. An older host ignores
// `orChatWith` and answers `not-found`, and opens the session without bringing gugu forward. Desktop only: the phone has no surfaces
// and answers `not-found` as before.
// 67 (app-files-core): `files.replace(file, content, { expectedVersion })` takes a text or JSON document too — its next
// version, refused (`content-changed`) when the text changed since that version, nothing written; and `files.create` takes
// no `contentType`: a file's name is its format. An older host refuses a document (`live-text-file`).
// 68 (app-context-menu.ts): `showContextMenu` with `file`, `selection?` and `place?` is the host's file menu, the App's `items`
// after it (@@@file-content-menu). An older host draws the App's rows alone.
// 69 (extension-programs.ts): an agent's tool call to a program carries `_meta['gugu/agentFace']`, that agent's face at a public
// address (the backend's `face` function). An older host sends no such key, nor does a host on a non-production backend.
// 70 (project-public-id.ts): a project's id is its project group's chat id in the App API too, the `project:<id>` agents say:
// `gugu.projects.list()`'s `id` and `workspace`, `{ workspace: 'project:<id>' }` in `gugu.files`, `getContext().workspace.projectId`,
// `listAgents()[].projectId` (null: in no project), `appState.activeProjectId`, `sessions.index({ project })`. This computer's
// own row id is refused, naming the id to use. An older host lists and takes the computer's row id.
// 71 (app-files-core): a chat file is one object, with no versions: `files.versions` / `files.readVersion` are gone, an entry
// has no `version` and carries `readOnly` (fixed when the file was made; a change to it is refused `read-only`);
// `files.replace` takes `expectedUpdatedAt` only; `files.copy(file, { name?, folder? })` makes a writable copy;
// `files.create` / `files.upload` take `readOnly`. An older host has no `files.copy`.
// 72 (groups only): no project ids at all. `getContext().workspace.chatId` and `listAgents()[].chatId` name the chat the session
// was created in (null / absent: none); `gugu.projects.list()` and the `project:<id>` workspace are gone; `sessions.index({ project })`
// takes an absolute directory only; a group's folder is `folder:<device>/<path>` (`ctx.chat.folders`: the reader's own mounts);
// `getAppState()` has no `activeProjectId`. An older host keeps API 71.
// 73 (spawn-actions.ts): `dispatch`'s `spawn.project` is `spawn.cwd`, and `spawn.chat` is required: the group the agent joins,
// or `'not_in_any_chat'`. In a group, `cwd` is in one of that group's folders on the computer it starts on (omitted: its only one);
// anything else is refused naming them. An older host takes `project` and starts an agent with no `chat` in no group.
// 74 (app-files-core): `files.rules({ chat })` reads a chat folder's rules (text, revision, canEdit) and
// `files.setRules({ chat }, text, { revision })` replaces them. A write a rule refuses is `denied` with
// `detail.reason: 'folder-rule'` (line, match, op, path, rule, message). An older host has neither verb.
// 75 (framed-host, agent-view): an App's program has `listAgents`, scoped by the same `agents:read` words as a page; every
// row carries `presentation` `{ tone, label }`, the status as gugu draws it (agentStatusPresentation). An older host has
// neither: `typeof gugu.listAgents` in a program, `row.presentation === undefined`.
// 76 (gugu-im-server, the Files App's tools): an agent names a chat file one way in every tool — `file`, its gugu-file://
// link, with `stamp` (when it was read) its own field for a replacement; a place is `folder`, a path from the top.
// download_file and file_put answer `file` and `stamp`; workspace__edit / delete take `file` / `files` and `folder`;
// message_send's file_path is file_put's own placement (default 附件). An older host takes `?stamp=` inside the link.
// 78 (session-app-pages): `lease.close({ page: true })` inside a call of the task also closes the page it lent (its tab;
// on a Gugu server, the task's page). An older host only releases the lease and leaves the page open.
// 79 (session-app-pages): `gugu.pages.acquire({ tab })` lends that browser tab of the calling task, by its
// tab id, or fails; never another tab in its place. An older host ignores `tab` and lends the task's usual page.
// 80 (folder-terminals): `files.terminalOffer` / `files.openTerminal({ workspace })` for a group folder.
// 81 (app-device-picker): `<gugu-device-picker>`, placed anywhere in a page, opens the host's own list of the person's computers.
// The page is told only the one they picked, as `context.device` (absent: this computer). An older host leaves the element empty.
// 82 (run-script.ts): `gugu.approveScripts` and `gugu.runScript`, with `scripts:run:all-machines`. The person lets a script
// run by its exact text; it is fed to `bash -s` here or, with `on`, over the SSH path to another machine.
// 83 (selection-menu-dom.ts): `files.showSelectionBar({ rect, items, onPress } | null)` draws gugu's one selection bar with the
// page's own buttons (an editor's marks, an App's picks), in the selection menu's look and place, in its stead. An older host
// has no such member.
// 84 (host-calls.ts, `VerbFacts.hosts`): who has a member is its row alone. An App's program has `readData` / `writeData` /
// `listData`, `callProgram` (with `device`: its own program on that computer, where the data is), `getAppState`,
// `readAgentHistory`, `stopAgent` and `notify`, as a page does, and no longer `onContextChanged` (main never told a program).
// A phone's page has `onProgramNotification` outside a session too, and no `bindings` nor `files.readText` / `exists` /
// `writeText` (a phone holds no working copy). An older host has none of the eight in a program.
// 85 (app-send-core.ts): `gugu.dispatch(text, { preselect })` ticks that agent of the person's in the sheet, in place of the
// page's session's; one the sheet does not list ticks nothing. Refused with `to`, with a draft of `refs` and without `my-agent`
// offered. `gugu.pickAgent({ preselect })` now refuses an empty or non-string one it used to ignore. An older host ignores
// `dispatch`'s and ticks the session's agent.
// 86 (unsaved-draft.ts): `files.draft(file, text, { base })` keeps the file's text the edits were typed against,
// `files.draftWithBase(file)` reads both, and `codemirror.unsavedDraft` is how gugu's own editors keep a draft. An older host
// has neither member.
// 87 (agent-card.ts): `<gugu-agent-picker>`, gugu's button for picking one of the person's agents: its face, name and computer
// on the button, and `gugu.pickAgent`'s sheet grouped by computer behind it (the sheet groups for `pickAgent` too). An older
// host leaves the element empty.
// 88 (manifest.ts): `agents:history:all-machines`: `readAgentHistory` reads an agent on the person's other online computers
// too, asked of that computer. An older host refuses a manifest naming it.
// 89: `<gugu-device-picker own>` holds its own pick, one a row of a list; `<gugu-member-picker>` picks one person or agent of a
// chat in gugu's sheet. An older host keeps one pick an App and leaves the member picker empty. `gugu.pickAgent` is
// `unavailable` on a page an agent works, as the two pickers are.
// 90 (app-dispatch-core.ts): `gugu.dispatch(text, { to: { agent }, arrival })`: a line the agent reads beside the message, as
// that App's words, and not part of the message. An older host ignores it.
// 91: `gugu.computers()`, the person's computers; `gugu.account`, small values of an App kept in the account and the same on
// all of them (account-app-values.ts); `gugu.installOn`, this App on one of them (app-on-computer.ts). An older host has none.
export const EXTENSION_API_VERSION = 91;

/** `gugu.account`: a key's shape, and the most one value and all of one App's values are as JSON, in bytes. */
export const ACCOUNT_KEY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const ACCOUNT_VALUE_MAX = 4 * 1024, ACCOUNT_VALUES_MAX = 16 * 1024;

/** `gugu.toast(text)`: the longest line, and the least time between two toasts of one App. */
export const APP_TOAST_MAX = 80;
export const APP_TOAST_INTERVAL_MS = 2000;

/** The chat a surface is drawn for, as `extensionChatOf` reads it (one read, both hosts). */
export interface ExtensionChat {
  /** @app What every `{ chat }` takes. */
  id: string;
  /** The group's or the topic's name; a private chat's is the other one's in it, by the name they gave themselves. @app A private chat's is the other one's. */
  name: string;
  /** @app A private chat is `dm`. */
  kind: 'group' | 'topic' | 'dm';
  /** The group: this chat for a group, the one a topic grew out of; null for a private chat and a topic of one. @app A topic's group, a group itself; `null`: private. */
  groupId: string | null;
  /** The folders the reader mounted on this group or private chat, on any of their machines. Absent: none (a topic: none). @app The folders the person mounted on it; needs `files:*`. */
  folders?: ExtensionChatFolder[];
}

/** A chat as a page sees it: a group's folders (paths, machines) only for a page that may read files. */
export function chatForCapabilities<T extends ExtensionChat>(chat: T, capabilities: readonly string[]): T {
  if (!chat.folders || capabilities.some((capability) => capability.startsWith('files:'))) return chat;
  const { folders: _folders, ...rest } = chat;
  return rest as T;
}

/** One folder mounted on a group, as the account records it. Its machine may be offline, or no longer have it. */
export interface ExtensionChatFolder {
  /** `folder:<device>/<path>`: the place `gugu.files.list({ workspace })` lists, on that machine. @app The place: `files.list({ workspace })`. */
  workspace: string;
  /** @app On its machine. */
  path: string;
  /** The machine's name. @app Its name. */
  machine: string;
  /** @app Whether that machine is. */
  online: boolean;
  /** Whether this computer is that machine: files elsewhere are only read. Absent on a phone. @app Elsewhere, files are only read. */
  thisMachine?: boolean;
  /**
   * Whether that machine tells another one what changes in it (its device row's `folder_watch`): false, its gugu is too
   * old to, and `files.onChanged` hears nothing there until it is updated. @app False: its changes are not heard until that machine's gugu is updated.
   */
  liveChanges?: boolean;
}

/**
 * Someone in a chat — identities only, never what anyone said (摩擦单 F36). Ids are `user:<uuid>`, as presence and the MCP
 * tools write them. `avatar`: their face as the host draws it — their upload, else their default face from their id —
 * 128px, a `data:` URL an `<img src>` takes as it is. Every member has one (absent only when their upload could not be
 * loaded); no one outside the chat does.
 */
export interface ExtensionMember {
  id: string;
  name: string;
  kind: 'human' | 'agent';
  avatar?: string;
}

/**
 * The working copy a surface works on, as `getContext().workspace` gives it: a session's (`sessionId`, its agent, the
 * machine it is on) or a folder mounted on a group. `id` is what `gugu.files` names it by (`{ workspace: id }`).
 */
export interface ExtensionWorkspace {
  /** `session:<id>` or `folder:<device>/<path>`: the place `gugu.files.list({ workspace: id })` lists. @app The place: `{ workspace: id }`. */
  id: string;
  /** The session it is the working copy of; absent for a group's folder. @app Its session; absent: a mounted folder. */
  sessionId?: string;
  /** Its agent, `user:<uuid>` — the one id an App names an agent by (F35), `listAgents`' `agentId`. Absent: none yet. @app Its agent, `user:<uuid>`. */
  agentId?: string;
  /** The chat its session was created in; absent: none — ❌ "". @app The chat the session was created in. */
  chatId?: string;
  /** The folder every task with no project works in, shared by them all: no project's, and not this task's alone. @app The folder sessions without one of their own share. */
  taskHome?: true;
  /**
   * Absolute path of its working copy — present only with `files:read` or `files:write`. Absent means "not
   * granted" (or not open on this computer), never "none": an extension must not read a missing root as permission to guess.
   * @app Its absolute path, with `files:*`, when it is on this computer.
   */
  root?: string;
  /**
   * The machine the session is on when it is not this computer (owner 10-16): what its page shows is that machine's, and
   * its `callProgram` runs there. Absent for a session of this computer. `root` is then absent too — the program finds its
   * working copy stamped on its call (`gugu/workspaceRoot`), on its own machine.
   * @app The other computer it is on; absent: this one.
   */
  deviceId?: string;
  /** @app That computer's name. */
  deviceLabel?: string;
  /** A group's folder on another computer (`folder:`): only read from here, as the chat's folders say it. @app `false`: a mounted folder on another computer, only read. */
  thisMachine?: false;
}

/**
 * Who is working a page (owner 10-14): the person, or one of their agents — an agent's page is a card it
 * previews. A page is one copy opened somewhere, and this is one fact about it like where: what the page does in someone's
 * name is done in this one's.
 */
export type ExtensionOperator = { kind: 'person' } | { kind: 'agent'; id: string };
/**
 * API 32: a person's page also says who that person is by 咕咕号 — the signed-in account's own, the number people add and
 * @ them by. Absent until the host has looked it up (a context update follows); `null` when the account has none or it
 * could not be read (say so).
 */
export type ExtensionContextOperator = { kind: 'person'; guguNumber?: number | null } | { kind: 'agent'; id: string };

/**
 * Where this surface sits right now (真源原则 13): read-only facts, no permission needed. Where a page is open decides
 * only which of these are present — never which calls it may make, nor what a call means. Every call names its target
 * (a chat, a session, a file) itself, from these facts or anywhere else.
 */
/** The computer the person picked in this App's `<gugu-device-picker>`, as its context says it. */
export interface ExtensionDevice {
  /** `device:<id>`, as `callProgram`'s `device` and `dispatch`'s `spawn.device` take it. */
  id: string;
  name: string;
  online: boolean;
}

/** API 82 A script as `gugu.approveScripts` shows it (at most `SCRIPTS_PER_ASK`, each `SCRIPT_MAX_CHARS`), and how `gugu.runScript` ended. */
export interface AppScript { name: string; script: string }
export interface AppScriptRun { code: number | null; stdout: string; stderr: string; ended: 'exit' | 'timeout' | 'too-much-output' }
export const SCRIPT_TIMEOUT_MS = 20_000, SCRIPT_OUTPUT_MAX = 4 * 1024 * 1024, SCRIPT_MAX_CHARS = 64 * 1024, SCRIPTS_PER_ASK = 16;

/**
 * `<gugu-device-picker>`'s box in the page's CSS px, and the page's width, for the host to open its list there. `own`: the
 * element's own pick, not the App's; `value`: the computer it holds.
 */
export interface ChooseDeviceArgs { x: number; y: number; width: number; height: number; viewport: number; own?: boolean; value?: string }

/** The computer a `<gugu-device-picker own>` shows. */
export interface ExtensionDeviceCard extends ExtensionDevice { thisComputer: boolean }

/** One of the person's computers as `gugu.computers()` says it; `screen: false`: a server, with no window of its own. */
export interface ExtensionComputer extends ExtensionDeviceCard { screen: boolean }

/** One of the person's agents as `<gugu-agent-picker>`'s button shows it. */
export interface ExtensionAgentCard {
  /** `user:<uuid>`. */
  agentId: string;
  name: string;
  /** Its face as a `data:` URL; null: not drawn. */
  face: string | null;
  /** The computer it is on, by name; null: not said (unknown, or the assistant's own cloud computer). */
  computer: string | null;
  thisComputer: boolean;
  /** That computer takes work now. */
  online: boolean;
}

export interface ExtensionHostContext {
  /** Bridge revision, so an extension built against a later host can say so. @app The API this gugu speaks. */
  apiVersion: number;
  /**
   * Which tab this is, when several tabs of the same kind are open. Without it an extension cannot tell its own
   * instances apart. Absent on a page nobody draws — the background page, a program.
   * @app Which of your open tabs this is.
   */
  tabId?: string;
  /** Opaque state of this navigation page; never grants or selects a resource. @internal */
  viewState?: Record<string, unknown>;
  /** Back may reveal this tab's host-recorded conversation opener; no target ids are exposed. @app What `navigation.go` can do now. */
  navigation?: { canBack: boolean; canForward: boolean; backToConversation?: boolean };
  /** A host modal's initial data, under the opener's context and existing grants. @app On a dialog's page: the `data` it was opened with. */
  modal?: { data?: unknown };
  /** An App-owned, non-activating native surface; content and control rules belong to the App. @app On a floating surface: its `id`, `data` and whether it is `decorative`. */
  surface?: { id: string; data?: unknown; decorative?: boolean };
  /**
   * The conversation this surface is in (its panel, 「在本群打开」, a session's tab): a group, a topic or a private chat, with who is in
   * it — changes arrive by `onContextChanged`. Absent is a real answer: not in a chat. ❌ No `placement` field: an App
   * decides how to look from which of these facts are present, its capabilities and its layout (L3 评审第 2 条).
   */
  /** Apps through API 26 receive members with the first answer; API 27+ reads them through chats.members. @app The chat the page is in. In a session's tab: the person's private chat with its agent. */
  chat?: ExtensionChat & { members?: ExtensionMember[] };
  /**
   * The working copy this surface works on — a session's tab: that session's; a page opened on a group folder's file: that
   * folder. Absent is a real answer: it works on none. A session's tab has both: `chat` is the person's
   * private chat with that session's agent.
   * @app The working copy the page is on: the session's, or a chat's mounted folder.
   */
  workspace?: ExtensionWorkspace;
  /**
   * The file this surface was opened for — present only when the person opened that file with this App. It names
   * where it lives (`{ chat, id }` or `{ workspace, id }`), so `gugu.files.open(ctx.file)` opens it, and it is the one
   * file an App that asked for nothing may open. Absent is a real answer: opened for its own sake. `readOnly`: a file
   * outside the working copy, which a page only reads.
   * @app The file it was opened for, for good: `files.open(ctx.file)`.
   */
  file?: AppFileRef & { id: string; readOnly?: true };
  /** API26: untrusted, immutable initial data from the sender of a message. @app In a message card: its id, the message showing it, the one it was sent in, its `data` and who sent it. */
  widget?: { id?: string; originMessageId?: string; messageId: string; data: Record<string, unknown>; sender: string | null };
  /** API 81: the computer picked in this App's `<gugu-device-picker>`. Absent: this computer. It grants nothing: each call there is checked as ever. @app The computer picked in `<gugu-device-picker>`; absent: this one. */
  device?: ExtensionDevice;
  /** Who is working this page (`user:<uuid>` for an agent). Absent on a page nobody draws — the background page, a program. @app Who works the page: `{ kind: 'person', guguNumber }` (`null`: none, or unread) or `{ kind: 'agent', id }`. */
  operator?: ExtensionContextOperator;
  /** BCP-47 tag of the interface language the user is reading. @app The language the person reads, as `zh-CN`. */
  locale: string;
  /** Whether the host is currently painting light or dark. @app Your styles follow it by themselves. */
  themeMode: 'light' | 'dark';
  /** The person's color theme, when one is on: `--em-*` palette values the runtime applies over ui.css. Not for pages to read: they use the `--em-*` names. @internal */
  themeColors?: Readonly<Record<string, string>>;
  /** The phone's system typography factors; App CSS reads the host's tokens. @internal */
  typographyScale?: { body: number; title: number };
  /** What this extension may actually do right now, after any revocations, on this host. @app What you may do now, with what was taken back gone. */
  capabilities: readonly ExtensionCapability[];
  /** How the host is showing this surface at the moment. Absent on a page nobody draws. @app How the page shows now. */
  layout?: ExtensionLayoutState;
}

/**
 * Which page a message or a call came from, as the host knows it — the place facts of that page's `getContext()`, in
 * the same shape (`onViewMessage`'s `from`, a page's `callProgram`). Filled by the host, never by the page.
 */
export type ExtensionPageFrom = Pick<ExtensionHostContext, 'tabId' | 'workspace' | 'file' | 'operator'> & {
  chat?: ExtensionChat;
};

export interface ExtensionLayoutState {
  /** @app On screen now. */
  visible: boolean;
  /** @app The window is. */
  fullscreen: boolean;
  /** @app In CSS px. */
  width: number;
  /** @app In CSS px. */
  height: number;
}

/**
 * The half of the layout only the renderer can know: the surface's own box and
 * whether it is on screen at all.
 *
 * Split from `fullscreen` on purpose — that one is a window fact main reads
 * directly. Letting the renderer report it too would mean two sources for one
 * truth, and the stale one wins whichever way you order them.
 */
export interface ExtensionSurfaceMetrics {
  visible: boolean;
  width: number;
  height: number;
  /** Trusted host renderer's position in its content viewport, when native page mounting is available. */
  x?: number;
  y?: number;
  clip?: { x: number; y: number; width: number; height: number };
  /**
   * A menu, toast or drag layer of the host lies over part of the page. The page stays on screen (`visible`),
   * but a native view drawn above the host would cover that layer, so native views hide while this is set.
   */
  occluded?: boolean;
}

/**
 * What the app itself is showing right now.
 *
 * Separate from `ExtensionHostContext` on purpose. Context answers「我这块 surface
 * 坐在哪」—— low-frequency, stable for most of a tab's life. This answers「用户此刻
 * 在干什么」, which moves every time they click a tab. Folding them together would
 * make every theme change re-push「用户是不是切会话了」and every pane switch re-push
 * the locale, so every surface would have to diff a payload to find out which of
 * two unrelated things actually moved.
 *
 * Read-only, and deliberately so: this is a *state* surface. Asking the app to
 * switch to some agent is a control verb and does not live here.
 */
export interface ExtensionAppState {
  /**
   * Whether gugu's own window is in the foreground.
   *
   * Read by main from the window itself, never reported by the renderer — the
   * same rule `ExtensionSurfaceMetrics` states for `fullscreen`: one truth, one
   * source, or the stale writer wins whichever way you order them.
   * @app gugu's window is in front.
   */
  windowFocused: boolean;
  /**
   * The session whose view the user is currently looking at, or `null` when no session
   * view is on screen.
   *
   * An App whose own `context.session.id` differs from this is being told, in
   * so many words,「用户现在看的不是我这条会话」—— which is a fact it can act on
   * (stop animating, stop polling), not an error.
   * @app The session on screen. Not your `workspace.sessionId`: the person is elsewhere, stop animating and polling.
   */
  activeSessionId: string | null;
  /**
   * The panes of that session view, in on-screen order.
   *
   * A list, not a single field: the workspace panel splits, and each pane keeps
   * its own active tab. 「当前打开的那个 agent」is genuinely plural here, so a
   * lone `activeAgentId` would start lying the moment anyone splits the view.
   * @app Each pane: `{ paneId, focused, activeTab: { tabId, kind, agentId?, filePath? } | null }`. The view splits: never assume the first. It says what is open, not what is painted.
   */
  panes: readonly ExtensionPaneView[];
}

/** One pane of the workspace panel, and what it is showing. */
export interface ExtensionPaneView {
  paneId: string;
  /** The pane the user's keyboard is in. Exactly one, whenever any pane exists. */
  focused: boolean;
  /** What that pane currently shows, or `null` when the pane holds nothing. */
  activeTab: ExtensionPaneTab | null;
}

/**
 * The tab a pane is showing.
 *
 * `kind` is handed over verbatim as the host's own word, and is NOT a closed
 * union: the tab-provider registry is open and extensions register kinds of
 * their own, so any union written here would be wrong as soon as someone
 * installs anything. A surface that does not recognise a kind should ignore it,
 * not treat it as a bug.
 */
interface ExtensionPaneTab {
  tabId: string;
  kind: string;
  /**
   * The agent this tab is showing — present only when the tab *is* an agent AND
   * this surface holds `agents:read`.
   *
   * Absent means「没给我看」, never「不是 agent」: `kind` already answers the
   * second question. Same shape as `workspaceRoot` in the context, for the same
   * reason — being told which agent the user is looking at is an agent fact, and
   * consent for it is the consent the user gave for agent facts.
   */
  agentId?: string;
  /**
   * The file this tab is showing, workspace-relative — present only when the tab
   * *is* a file AND this surface holds `files:read`.
   *
   * Gated, unlike `context.file`: that one is the file this page was opened
   * for, because this extension claimed the type. Which files the user has open
   * *elsewhere* is a fact about the working copy, and that is what
   * `files:read` covers.
   */
  filePath?: string;
}

/**
 * One agent, as an extension sees it.
 *
 * Named in the extension's vocabulary, not the host's: inside gugu this row is a
 * *conversation*, but an extension author is looking at「一个 agent」. Leaking the
 * internal word would make the API teach the wrong model, and would tie a public
 * surface to a table name.
 *
 * Every uncertain field is `null` rather than a stand-in value —「问不出来」and
 *「确实是零」must stay distinguishable (behavior tab-extensions:「如实给空,
 * ❌ 凑一个数字冒充」).
 */
export interface ExtensionAgentView {
  /** `user:<uuid>`: the agent's gugu identity, the one id an App names an agent by (F35). @app `user:<uuid>`, as every call takes an agent. */
  agentId: string;
  /** @app For `showSession`. */
  sessionId: string;
  /** Which of the person's machines it runs on (`null` = this one; others only with `agents:read:all-machines`, their live fields `null`). @app `null`: this computer. */
  deviceId: string | null;
  /** @app Its name. */
  deviceLabel: string | null;
  /** The chat its session was created in (API 72); `null`: none. @app The chat it was created in; `null`: none. */
  chatId: string | null;
  /** @app The session's name. */
  title: string;
  /** Which engine is behind it, or `null` when the host never recorded one. @app Its engine: `harness` for a new one like it. */
  providerId: string | null;
  /**
   * Its model, as `dispatch` to a new agent (and `session_spawn`) take one back: a Gugu model's `platform:<id>`, else the engine's
   * own; `null` when the session never chose one (its engine's default).
   * @app `null`: the engine's default.
   */
  model: string | null;
  /** That model's name as gugu's model menu shows it (a Gugu model's display name). Show `modelLabel ?? model`: `null` for an engine's own model, or when the catalog cannot name it. @app Show `modelLabel ?? model`. */
  modelLabel: string | null;
  /** Where it runs: `'acp'` a chat panel, `'pty'` a terminal — the words `dispatch`'s `spawn` and `session_spawn` take. @app `acp` a chat panel, `pty` a terminal. */
  transport: 'acp' | 'pty';
  /** The agent this one is listed under (its parent in the session list); null for a root. Not who spawned it. @app The one it is listed under. */
  parentAgentId: string | null;
  /**
   * This extension started it (`dispatch` to `{ new: true }`). Such an agent lives in a session of
   * its own, and is in this extension's own scope anyway. Only「是不是我」—
   * ❌ 不给别的扩展的 id。
   * @app You started it.
   */
  spawnedByThisExtension: boolean;
  /**
   * 基础态(spec agent-status-vocabulary):`idle` | `working` | `needs_user` | `error`;`null` = 这条会话没有状态源
   * (不发 hook 的终端会话)。
   * @app `idle`, `working`, `needs_user`, `error`; `null`: no status.
   */
  status: string | null;
  /**
   * 细分(spec agent-status-vocabulary),与 `status` 同一次落库:`working` 是 `running` | `parked`,`needs_user` 是
   * `approval` | `question` | `plan` | `dialog`(在等人做哪件事),`idle` 是 `done`(这一轮跑完了)| `plain`(被打断、
   * 退出或还没跑过)。`error` 没有细分,为 `null`;没有状态源的会话也是 `null`。
   * @app Finer: `running`, `parked` (only background work); `approval`, `question`, `plan`, `dialog`; `done`, `plain`.
   */
  detail: string | null;
  /**
   * API 75 The status as gugu draws it — the sidebar, the avatar and the phone read the same `presentAgentStatus`:
   * `tone` (`running`, `parked`, `needs_user`, `error`, `done`, `idle`, `none`…) and `label`, the key of its words in
   * gugu's catalogs (`agentStatus.<label>`: `running` 运行中, `needsApproval` 等你批准…). `done` is a finished turn its
   * owner has not seen yet. Count and show by this; ❌ derive another from `status` / `detail`.
   * @app The status as gugu draws it: `tone` (`running`, `parked`, `needs_user`, `error`, `done`: finished, not seen yet, `idle`, `none`…) and `label`, the key of its words. Show and count by it.
   */
  presentation: { tone: AgentStatusTone; label: AgentStatusLabel };
  /** Panel sessions only; `null` for a terminal, which cannot be asked. @app A turn is under way. */
  isGenerating: boolean | null;
  /** @app How the last turn ended. */
  lastStopReason: string | null;
  /**
   * Why its engine is gone, when it went away on its own: `adapter-exit` (the engine's process exited — `exitCode` /
   * `signal`) or `start-failed` (it never started), with the runtime's `message`. `null` while it is fine or was
   * stopped on purpose. Panel sessions only — a terminal's exit is not kept; a lost session keeps it until it starts again.
   * @app Why its engine went away by itself: `{ kind, message, exitCode, signal }`; `null`: fine, or stopped on purpose.
   */
  failure: { kind: 'adapter-exit' | 'start-failed'; message: string; exitCode: number | null; signal: string | null } | null;
  /**
   * Its newest tool call (ISO-8601), however long ago — compare it with the time yourself. A lost session keeps the last
   * one before its engine died. `null` for terminals and panel sessions not open, like the counters.
   * @app Its newest tool call, however long ago.
   */
  lastActionAt: string | null;
  /** Waiting on a human to approve something. Panel sessions only. @app More than 0: it waits for a person. */
  pendingPermissionCount: number | null;
  /** Turns typed but not yet sent. Panel sessions only. @app Messages waiting to be sent to it. */
  queuedPromptCount: number | null;
  /**
   * How much context its engine last reported in use, in tokens — what the next turn reads back. Panel sessions only,
   * and only while open, like the counters: `null` is "cannot be asked", ❌ zero.
   * @app What its next turn reads back.
   */
  contextTokens: number | null;
  /**
   * The account's limit as its engine last reported it (G3): `allowed`, `allowed_warning` (near it) or `rejected` until
   * `resetsAt` (ISO-8601); `window` is the engine's name for the limit (`five_hour`, `seven_day`, …), `utilization` how
   * much of it is used, as the engine says it. Panel sessions only, and only while open; an engine that never reported
   * one (a terminal, an API key, gugu's models) is `null`.
   * @app Its account's limit: `{ status: 'allowed' | 'allowed_warning' | 'rejected', resetsAt, window, utilization }`. Back off at a warning.
   */
  rateLimit: {
    status: 'allowed' | 'allowed_warning' | 'rejected';
    resetsAt: string | null;
    window: string | null;
    utilization: number | null;
  } | null;
  /**
   * When it was last interacted with, as the host stores it (ISO-8601 text).
   *
   * ❌ 不转成毫秒数:库里存的就是文本,转一道等于在公开面上引入一个时区/解析的
   * 猜测,而调用方拿 `Date` 一样解得动。
   * @app When it was last used.
   */
  updatedAt: string | null;
}

/**
 * One thing that was said in an agent's conversation.
 *
 * Deliberately flat text: what an extension gets is what was said, not gugu's
 * internal event shape. A richer structure would tie every extension to an
 * internal format that changes for reasons that have nothing to do with them —
 * so thinking blocks and tool calls are not in here at all.
 */
export interface ExtensionAgentMessage {
  messageId: string;
  /** `user` or `assistant`. */
  sender: string;
  text: string;
  /** Which turn it belongs to, for callers that want to regroup. */
  turnId: string;
  /**
   * Position in the conversation. Pass the page's `nextCursor` back as `before`
   * to walk further back.
   */
  seq: number;
  /**
   * When that turn began (ISO-8601), or `null` when the engine did not say —
   * ❌ 不拿当下时间冒充。
   */
  startedAt: string | null;
}

/**
 * One page of an agent's conversation, oldest turn first (newest last).
 *
 * `nextCursor` is `null` when the page reached the beginning. Anything else is
 * a `seq` to pass back as `before`. ❌ 别只给一个截断标志:一个说「还有」却不说
 * 「从哪继续」的分页,等于让调用方自己去猜内部序号。
 */
export interface ExtensionAgentHistoryPage {
  messages: ExtensionAgentMessage[];
  nextCursor: number | null;
}

/*
 * 「看这里」(behavior tab-extensions:「至多可以请 tab 定位到某处」)不在这里,
 * 而且是有意不在:那条 behavior 是一条 ❌ 项的**上限**——「❌ 给 agent 一套操作
 * tab 的工具,它至多可以请 tab 定位到某处」——不是一条要交付的能力。少做不越线,
 * 多做才越线。
 *
 * 之前这里有过一整套(请求类型 + 事件分支 + `window.gugu.onLocate` + 主进程的
 * 发送函数),唯独没有任何一个地方调用它。真要做,缺的不是这几行,是「agent 怎么
 * 指名一个 tab」:工具侧今天连 tab 地址都没有(extension-agent-actions.ts 只有
 * create/install/list)。那是一件独立的活,连同它的权限故事一起做,而不是先把
 * 一条谁也够不着的线埋在协议里。
 */

/** Events the host pushes to a surface. Each is a fact, never a command. */
export type ExtensionHostEvent =
  | { type: 'appSurface'; event: AppSurfaceEvent }
  | { type: 'taskPage'; event: import('./session-app-page-protocol').SessionAppPageEvent }
  | { type: 'projection'; watchId: string; packet: import('./projection-protocol').ProjectionHostPacket }
  | { type: 'projectionSource'; event: import('./projection-protocol').ProjectionSourceEvent }
  | { type: 'context'; context: ExtensionHostContext }
  | { type: 'modalFocus'; edge: 'first' | 'last' }
  /**
   * The user picked something the extension declared in its manifest.
   *
   * Declarative on purpose: the extension says *what* it offers, the host draws
   * it in host chrome and decides when it is reachable. An imperative
   *「给我一个菜单对象」API would put the extension in charge of the host's own
   * furniture, which is the line this design does not cross.
   *
   * Carries no permission of its own: being told a user clicked inside your own
   * tab is not an ability, and what the extension does next still goes through
   * the same capability checks as anything else.
   */
  | { type: 'command'; commandId: string }
  /** The host's Back, given to the page that claimed it (`navigationClaimBack`). */
  | { type: 'back' }
  /**
   * 后台实例发给视图的一条消息。
   *
   * 「跨会话共享的活实例」的另一半:后台持有活状态,视图靠这条把它画出来。
   * 广播给这个扩展**所有**活着的视图 —— 后台不选收件人,因为它本来就只有一份状态,
   * 「这条只给某一格看」是视图自己按上下文判断的事。
   */
  | { type: 'from-background'; message: unknown }
  /**
   * 某个视图发给后台的一条消息,附带那个视图的上下文。
   *
   * `from` 是**宿主填的**,不是视图自报:后台据此判断「这条是从哪个对话、哪条会话、哪个文件来的」,
   * 而一个能自报上下文的视图等于能冒充别的会话。形状就是那一页 `getContext()` 里的那几项(真源原则 13)。
   */
  | {
      type: 'from-view'
      message: unknown
      from: ExtensionPageFrom
    }
  /**
   * Files changed where a page asked to hear about them (`gugu.files.onChanged(place, fn)`): a session's working copy on
   * disk, or a chat's workspace.
   *
   * This is the channel behavior tab-extensions asks for —「tab 自己感知到文件变化并重画」—— and it is deliberately the
   * ONLY one an agent's work reaches a surface through. The host does not tell a tab what an agent did, or ask it to
   * redraw: it states that files moved, and the tab decides whether that concerns it. Anything stronger would make
   * extensions part of the agent loop.
   *
   * Working-copy paths are relative and POSIX-separated, the ids `gugu.files.list` gives. A chat says which files (#7257):
   * the account's revisions name them, and the host reads those rows once for the batch — `entries` as `gugu.files.list`
   * gives them, `gone` the ids no longer there for whoever reads. Rides on `files:read`, re-read at every batch.
   *
   * `resync` (a working copy only) means "re-read what you care about": the watcher lost its place. It carries no paths
   * on purpose — a guessed set would be worse.
   */
  | { type: 'filesChanged'; watchId: string; place: AppPlace; change: ExtensionFileChangeBatch }
  /** How far a `files.download` of a working copy's file or folder is. */
  | { type: 'downloadProgress'; transferId: string; done: number; total: number }
  /**
   * What the app is showing moved — a pane switched tabs, the view split, the
   * user changed session, or the window gained or lost the foreground.
   *
   * Carries the whole state rather than a delta: it is small, it is pushed only
   * when something actually differs, and a delta would force every surface to
   * keep a replica of the host's layout just to apply it. The scoping is already
   * baked into the payload (`agentId` present only with `agents:read`), so this
   * event needs no capability of its own — a surface without the consent simply
   * gets a state with those fields absent.
   */
  | { type: 'appState'; state: ExtensionAppState }
  /**
   * These agents changed — someone started, stopped, began generating, finished,
   * or is now waiting on a human.
   *
   * Ids only, on purpose. It states that something moved and lets the surface
   * decide whether that concerns it, exactly as `filesChanged` does for the
   * working copy; a surface that cares calls `listAgents` for the details. The
   * alternative — pushing full agent views — would put a second copy of that
   * shape on a hot path, and the two would drift.
   *
   * Rides on `agents:read`, the same way `filesChanged` rides on
   * `files:read`: a surface without it is never subscribed. Ids are filtered
   * to the declared scope, so `agents:read` alone never hears about an agent in
   * another session.
   */
  | { type: 'agentsChanged'; agentIds: readonly string[] }
  /**
   * #1928 The schedules of the agent a page's binding is with changed (`gugu.bindings.onSchedulesChanged(name, fn)`): the
   * binding's name only, as `filesChanged` says files moved — the page lists them again. Rides on `chat:schedules`, checked
   * again before each; once it is gone the host stops listening and says nothing more.
   */
  | { type: 'schedulesChanged'; binding: string }
  /** `gugu.account.watch`: the value of a key this App watches, now and after each change; `null`: none. */
  | { type: 'accountValue'; key: string; value: unknown }
  /** What this page hears of its own topic (`gugu.cloud.on`): a broadcast's payload, or that it is (re)subscribed: read again then. */
  | { type: 'cloudHeard'; topic: string; event: string; heard: { subscribed: true } | { payload: Record<string, unknown> } }
  /**
   * The person clicked a banner this extension posted. Delivered to the background
   * page and to this extension's tabs in the session the banner opened; `tag` and
   * `data` are the extension's own, handed back verbatim.
   */
  | { type: 'notificationClicked'; tag?: string; data?: unknown }
  /**
   * The person opened a link into this extension (`gugu://ext/<id>/<tab>/<path>?<query>`),
   * from a browser, a document, anywhere outside gugu. The host opened `tab` in the
   * session on screen; this says what the link pointed at inside it. A pill to a chat's file (App 引用) is one too:
   * `query` its place, `file` the file's id (#7257) — null for a gugu link, which names no file.
   */
  | { type: 'link'; tab: string; path: string; query: Record<string, string>; file: string | null }
  /**
   * One of this extension's MCP programs sent a notification — e.g. after an agent used its
   * tool. Handed over verbatim to the background page and every live view of the extension.
   */
  | { type: 'programNotification'; server: string; method: string; params?: unknown };

/** The background page's own preload argument: its `gugu` has the background's members, not a page's (`VerbFacts.hosts`). */
export const BACKGROUND_PAGE_ARG = '--gugu-app-background';

type ExtensionFileChangeKind = 'create' | 'update' | 'delete';

export interface ExtensionFileChange {
  kind: ExtensionFileChangeKind;
  /** Workspace-relative, POSIX separators — a session file's id in `gugu.files`. */
  path: string;
}

export type ExtensionFileChangeBatch =
  | { kind: 'changes'; changes: ExtensionFileChange[] }
  | { kind: 'resync' }
  /** A chat's files (#7257): these as they are now; `gone` ids are no longer there. */
  | { kind: 'entries'; entries: AppFileEntry[]; gone: string[] };

/** Who runs an App's code: a desktop page, a phone page, its MCP program, its background page (`VerbFacts.hosts`). */
export type AppHost = 'page' | 'phone' | 'program' | 'background';

/** Everything the host knows about one verb — one row each in `BRIDGE_VERBS`. */
interface VerbFacts {
  /** The capability it needs, or null when it needs none — or which one, from what the call names (`dispatch`'s target). */
  needs: ExtensionCapability | null | ((args: Record<string, unknown>) => ExtensionCapability | null);
  /**
   * The hosts that have it, when not every one does. Absent: all of them. The one fact of who has a verb: every host's
   * `gugu` is built from it (`hostMembers`), and every host's door refuses by it (`callRefusal`). A host leaves out the
   * members it has not (`typeof gugu.x`), so none of them stands there refusing.
   * - `page`: an App's page on a computer (tab, panel, widget, modal). Its own tab, the person's gesture on it, and what
   *   needs the computer it is on: a shell (`runScript`), its keychain and prompt library, its Finder and terminal, its
   *   WebContents (projection, mounted pages), its agents (`taskMessage`, `stopAgent`), its notifications.
   * - `phone`: an App's page on the phone. A page's own facts (title, gesture, modal, back), but no computer: what needs
   *   one is not its, nor anything of a conversation binding (a phone binds no App to one).
   * - `program`: an App's MCP program. No page, no gesture, nobody clicks it: it does not hear a page's lifecycle
   *   (`appState`, `agentsChanged`), a banner click or a link, nor its own `programNotification`.
   * - `background`: the background page; its word to the App's pages is its own (`broadcastToViews`).
   * A call from another machine (`agentSession.app_call`) is checked there as `program` (`app-call-from-machine.ts`),
   * so a `machine` verb a page has elsewhere is a program's too.
   */
  hosts?: readonly AppHost[];
  /**
   * Only inside the person's gesture (a click, a key), checked where a page script can neither fake nor extend it:
   * `true` always; a function, for the calls that need one — when the host is to show its picker (`filesUpload` with no
   * bytes, `dispatch` with no target) or fill a composer. Only a page has a gesture: from anyone else such a call is refused.
   */
  gesture?: true | ((args: Record<string, unknown>) => boolean);
  /**
   * It follows the machine of the page's session (owner 10-16「程序跟着数据」): a page in a session on another of the
   * person's machines has it done THERE (`agentSession.app_call`), and that machine does it only for a verb with this.
   * `place`: the machine of the working copy the call names (`{ session }`), never a chat's — a chat's files are the same
   * from every machine.
   */
  machine?: true | 'place';
  /**
   * It only reads, on the machine it follows: done or not, nothing there changed. Such a call to another machine goes
   * out while the cloud computer's state is still being read (a paused one refuses it after); any other call waits for it.
   */
  reads?: true;
}

/**
 * Every call an extension can make, one row each: the capability it needs, whether a background page may call it, whether
 * it needs the person's gesture (L11 B4), what an agent working the page gets instead of the person's screen.
 *
 * One table rather than spread across handlers so that "what needs consent" — and every other fact of a verb — is
 * answerable by reading a single screen; the enforcement indexes it, so a verb cannot quietly ship without its row,
 * and a row without any of its facts does not build.
 */
export const BRIDGE_VERBS = {
  taskMessage: { needs: 'agents:tools', gesture: true, hosts: ['page'] },
  showTaskPages: { needs: 'agents:tools', hosts: ['program'] },
  taskPageAcquire: { needs: 'agents:tools', hosts: ['program'] },
  taskPageSend: { needs: 'agents:tools', hosts: ['program'] },
  taskPageMaintain: { needs: 'agents:tools', hosts: ['program'] },
  taskPagePresentation: { needs: 'agents:tools', hosts: ['program'] },
  taskPageFilePayloads: { needs: 'agents:tools', hosts: ['program'] },
  taskPageRelease: { needs: 'agents:tools', hosts: ['program'] },
  taskPageMount: { needs: 'agents:tools', hosts: ['page'] },
  taskPageUnmount: { needs: 'agents:tools', hosts: ['page'] },
  /** Generic picture/input resources. Scope comes from the host's task binding, not the argument object. */
  projectionCreate: { needs: 'agents:tools', hosts: ['program'] },
  projectionPublish: { needs: 'agents:tools', hosts: ['program'] },
  projectionPresent: { needs: 'agents:tools', hosts: ['program'] },
  projectionClose: { needs: 'agents:tools', hosts: ['program'] },
  projectionClosed: { needs: 'agents:tools', hosts: ['program'] },
  projectionInputResult: { needs: 'agents:tools', hosts: ['program'] },
  projectionWatch: { needs: 'agents:tools', hosts: ['page'] },
  projectionUnwatch: { needs: 'agents:tools', hosts: ['page'] },
  projectionSend: { needs: 'agents:tools', hosts: ['page'] },
  /** The App's own sandboxed page, in the host's dialog shell. No new authority or per-call consent. */
  modalOpen: { needs: null, hosts: ['page', 'phone'] },
  appSurfaceOpen: { needs: 'agents:tools', hosts: ['program'] },
  appSurfaceScreen: { needs: 'agents:tools', hosts: ['program'] },
  appSurfaceUpdate: { needs: 'agents:tools', hosts: ['program'] },
  appSurfaceClose: { needs: 'agents:tools', hosts: ['program'] },
  appSurfacePost: { needs: 'agents:tools', hosts: ['page'] },
  modalClose: { needs: null, hosts: ['page', 'phone'] },
  /** Runtime keyboard traversal at the edge of a modal guest; not an App-facing member. */
  modalKey: { needs: null, hosts: ['page', 'phone'] },
  /** Facts about where this surface sits. */
  getContext: { needs: null },
  navigationGo: { needs: null, hosts: ['page', 'phone'] },
  /** The page holds a Back step of its own (a folder inside the App): the host's Back goes to it first (`onBack`). */
  navigationClaimBack: { needs: null, hosts: ['page', 'phone'] },
  showContextMenu: { needs: null, hosts: ['page', 'phone'] },
  /** `<gugu-device-picker>` was pressed: the host's list opens at it. The pick arrives as `context.device`; the list never does. */
  chooseDevice: { needs: null, gesture: true, hosts: ['page'] },
  /** API 91 (app-on-computer.ts): this App, on another of the person's computers. */
  installOn: { needs: null, hosts: ['page'] },
  /** `<gugu-device-picker own value>`: the name of one computer the page holds by id, as picking it told the page. */
  deviceCard: { needs: null, hosts: ['page'] },
  /** `<gugu-member-picker>` was pressed: the person picks in gugu's sheet; the page hears only that member. */
  chooseMember: { needs: 'chat:read', gesture: true, hosts: ['page', 'phone'] },
  /** `<gugu-agent-picker>` was pressed: the person picks in gugu's sheet; the page hears only that agent. */
  chooseAgent: { needs: null, gesture: true, hosts: ['page', 'phone'] },
  /**
   * `<gugu-agent-picker value>`: the face, name and computer of an agent the page already names by id. Any of the person's,
   * on any computer: the reach that reads all of those (`listAgents`), ❌ plain `agents:read` (the App's own agents).
   */
  agentCard: { needs: 'agents:read:all-machines', hosts: ['page', 'phone'] },
  /**
   * What the app is showing right now.
   *
   * No capability of its own: the answer is already scoped field by field
   * (`agentId` needs `agents:read`, `filePath` needs `files:read`), so
   * requiring one at the door would put「窗口在不在前台」behind a consent that has
   * nothing to do with it — and a surface that only wants to stop animating when
   * the user looks away would have to ask for agent access to find out.
   */
  getAppState: { needs: null },
  /** Rename this tab (its own tab only). */
  setTabTitle: { needs: null, hosts: ['page', 'phone'] },
  /** Mark this tab as having something new (its own tab only). */
  setTabBadge: { needs: null, hosts: ['page', 'phone'] },
  /** Say whether a tab this page drew has edits not yet saved: the host's dot, and its question before closing. */
  setTabDirty: { needs: null, hosts: ['page', 'phone'] },
  /** Ask the host to open an http(s) URL: a tab in the page's chat/session, or the system browser with external:true. */
  openBrowserTab: { needs: null },
  /** Say something went wrong, loudly, where the user can see it. */
  reportError: { needs: null },
  /**
   * 视图 → 自己的后台实例。
   *
   * 不要能力:这是扩展**跟自己说话**,两端都在同一个扩展的沙箱里,信道不跨扩展边界
   * (宿主按 session 认身份并路由,❌ 不接受调用方自报是谁)。一条消息能做成什么,
   * 仍然由它落到的那一头各自的能力决定 —— 后台想读文件照样要 `files:read`。
   */
  // 演练里也照常:App 跟自己的后台页说话,是 App 自己的事(owner 10-13)。
  sendToBackground: { needs: null, hosts: ['page'] },
  /** 后台 → 自己所有活着的视图。同上,不要能力。 */
  broadcastToViews: { needs: null, hosts: ['background'] },
  /**
   * Hand something to someone (15, app-dispatch-core.ts): a member of a chat (a whisper, or `visible`), one of the person's
   * agents, a new agent — or only a draft into a chat's or an agent's composer. No target: the person picks in the host's
   * sheet, seeing all that will go, and their press is the consent; a named target needs what its delivery always needed.
   * An agent working the page is handed back what would have reached the person's screen, answered as cancelled.
   */
  dispatch: { needs: dispatchNeeds, gesture: dispatchNeedsGesture },
  /**
   * A chat's messages, as whoever reads sees them (`app-messages-core.ts`): a stretch of its timeline or one thread, and the
   * ones holding a piece of text or naming a file — the doors an agent's `message_history` / `message_search` take.
   */
  bindingsGet: { needs: 'chat:unread', hosts: ['page'] },
  /**
   * #1927 (40): the bound conversation's chat-folder files, read only and as the person — one folder listed, one file's
   * text read, by its path there. The host finds the chat from the binding; the call never names one.
   */
  bindingsList: { needs: 'chat:files', hosts: ['page'] },
  bindingsRead: { needs: 'chat:files', hosts: ['page'] },
  /**
   * #1928 (43): the schedules of the agent the bound conversation is with — listed, heard changing (`schedulesChanged`),
   * and changed through the host's schedule store by the caller's operation id. The host finds the agent from the binding.
   */
  bindingsSchedules: { needs: 'chat:schedules', hosts: ['page'] },
  bindingsSchedulesWatch: { needs: 'chat:schedules', hosts: ['page'] },
  bindingsScheduleControl: { needs: 'chat:schedules:control', hosts: ['page'] },
  /**
   * #1925 (44) A short line in the host's own toast, as the host says 「更改已保存」 after a save: only from a page the person
   * works, while it is on screen and has the focus; text only (no action, link or icon), at most `APP_TOAST_MAX` characters,
   * one every `APP_TOAST_INTERVAL_MS` (else `rate-limited`). No capability: it says nothing outside what the page could
   * show itself, and only while the person is looking at it.
   */
  toast: { needs: null, hosts: ['page', 'phone'] },
  /** 64 A widget page's content is drawn (`gugu.ready()`): the host takes its last picture away and keeps this one. */
  ready: { needs: null, hosts: ['page', 'phone'] },
  messagesHistory: { needs: 'chat:read' },
  messagesSearch: { needs: 'chat:read' },
  /**
   * The chats whoever reads is in, and who is in one — what an agent's `message_conversations` / `message_members` read
   * (`app-files-core.ts`): an App's own page anywhere can offer a chat, and its people, without being drawn in one.
   */
  chatsList: { needs: 'chat:read' },
  chatsMembers: { needs: 'chat:read' },
  /**
   * `gugu.cloud` (31, app-cloud-core.ts): the App's own part of the cloud, as the person; the database judges who may see and
   * do what. A read is anyone's. A write is the person's press on a page, and on a page an agent works it is not done; a
   * program writes for the agent whose call it runs, the agent named by what gugu stamped on that call.
   */
  /**
   * `gugu.prompts` (34): the person's own prompts, the 「我的」 group of the composer's `/` menu (prompt-library.ts). An App's
   * prompts are listed, never written; a delete is shown to the person at once with its undo.
   */
  promptsList: { needs: 'prompts', hosts: ['page', 'program', 'background'] },
  promptsSave: { needs: 'prompts', hosts: ['page', 'program', 'background'] },
  promptsDelete: { needs: 'prompts', hosts: ['page', 'program', 'background'] },
  cloudRead: { needs: null },
  cloudWrite: { needs: null, gesture: true, hosts: ['page', 'phone'] },
  /**
   * `gugu.credentials` (61, app-credentials.ts): a request the host sends for the page with the credential the person
   * picked for that website; the value never reaches the page. Gated by `permissions.credentials`, `permissions.network`
   * and that pick, not a capability word. A page an agent works never uses the person's credential: a read there answers
   * `unavailable`, a write is handed to the agent.
   */
  credentialsRead: { needs: null, hosts: ['page'] },
  credentialsWrite: { needs: null, gesture: true, hosts: ['page'] },
  credentialsChoose: { needs: null, gesture: true, hosts: ['page'] },
  cloudProgramWrite: { needs: null, hosts: ['program'] },
  cloudSubscribe: { needs: null, hosts: ['page', 'phone'] },
  cloudUnsubscribe: { needs: null, hosts: ['page', 'phone'] },
  /** API 91 (app-account-values.ts): the person's computers, and an App's own values in their account. */
  computers: { needs: null, hosts: ['page', 'program', 'background'] },
  accountGet: { needs: null, hosts: ['page', 'program', 'background'] },
  accountSet: { needs: null, hosts: ['page', 'program', 'background'] },
  accountWatch: { needs: null, hosts: ['page', 'program', 'background'] },
  /**
   * The person picks one of their own agents in the host's 「交给谁」 sheet, in the App's words: an App never lists them.
   * The answer is whom, or that they cancelled.
   */
  pickAgent: { needs: null, gesture: true, hosts: ['page', 'phone'] },
  /**
   * The agents at work, and how each one is doing.
   *
   * The capability named here is the NARROW one; `agents:read:all` satisfies it
   * too and widens the answer instead of unlocking a different verb — same
   * question, bigger room. Enforced in `hasCapability`, so a surface declaring
   * only the wide word is not refused at the door.
   */
  listAgents: { needs: 'agents:read' },
  /**
   * What one agent has been saying.
   *
   * A capability of its own, never folded into `agents:read`:「看看 agent 在忙
   * 什么」and「读我所有对话」are different sentences to the person deciding, and
   * merging them would make the narrower one unobtainable — you would have to
   * hand over the conversation to get a status light.
   */
  readAgentHistory: { needs: 'agents:history', hosts: ['page', 'program', 'background'] },
  /** External CLI history is every session, never only the agents this App started. */
  sessionsIndex: { needs: 'agents:history:all', machine: true, reads: true },
  sessionsRead: { needs: 'agents:history:all', machine: true, reads: true },
  /**
   * Stopping one of the agents this App reaches (starting one, telling one: `dispatch`).
   *
   * ❌ 没有第二道闸。谨慎发生在安装那一刻,不在调用那一刻(behavior tab-extensions)。
   * 起会话和投轮次确实会消耗额度,但那是使用这个产品的后果,不是一个需要独立守卫
   * 的类别 —— agent 早就能递归起 agent,中间也没有预算闸。
   */
  stopAgent: { needs: 'agents:control', hosts: ['page', 'program', 'background'] },
  /**
   * The extension's own data folder, shared with the MCP programs it runs
   * (`GUGU_EXTENSION_DATA_DIR`). No capability: it is the extension's own storage,
   * reachable by nothing else, and removed with it. Storage only: a program that wants
   * pages to notice what it wrote sends a notification.
   */
  readData: { needs: null, machine: true, reads: true },
  writeData: { needs: null, machine: true },
  listData: { needs: null, machine: true, reads: true },
  /**
   * A tool of this extension's own MCP program whose visibility includes `app` (MCP Apps).
   * No capability of its own, like `sendToBackground`: the extension is talking to itself.
   * The program still runs only while `agents:tools` is granted.
   */
  callProgram: { needs: null, machine: true },
  /** The person lets the App run these scripts, in the host's sheet with each one's text. Nothing else makes a script runnable. */
  approveScripts: { needs: 'scripts:run:all-machines', gesture: true, hosts: ['page'] },
  /** One script they approved, to the character, on this computer or a machine they reach over SSH. */
  runScript: { needs: 'scripts:run:all-machines', hosts: ['page'] },
  /** Post a system banner under this extension's name. */
  notify: { needs: 'notifications', hosts: ['page', 'program', 'background'] },
  /**
   * A link that opens one of this extension's tabs from outside gugu — for a README,
   * an email, an OAuth redirect. No capability: a link does nothing until a person
   * clicks it, and what it opens is this extension's own tab.
   */
  linkTo: { needs: null },
  /*
   * `gugu.files` (L3, 真源原则 9 / 13). Every call names where the file is (`AppPlace`, `AppFileRef`): a chat's
   * workspace or a session's working copy — never the page's own place behind its back. Open/reopen/close/download/
   * openWith decide their own gate: the file the host handed this page (`ctx.file`) needs nothing, any other needs
   * `files:read` (read-only) or `files:write` — so they are listed free here and checked in `app-files.ts`,
   * which is the only place that knows which case it is.
   */
  filesOpen: { needs: null },
  filesReopen: { needs: null },
  filesClose: { needs: null },
  filesList: { needs: 'files:read', machine: 'place', reads: true },
  /** Up to 512 KB of a working copy's file at an offset (`f.read`): how a file of any size is read, on its own machine. */
  filesRead: { needs: ({ ref }) => ref !== null && typeof ref === 'object' && 'workspace' in ref ? 'files:read' : null, machine: 'place', reads: true },
  /** A working copy's text whole, and whether it is there, in those pieces: gated as filesOpen, in `app-files.ts`. */
  filesReadText: { needs: null, hosts: ['page', 'program', 'background'] },
  /** 60 (file-selection.ts): Cite or Send pressed on the page's selection menu, in the person's gesture: a draft, or the host's own box. */
  filesSelectionAction: { needs: null, gesture: true, hosts: ['page', 'phone'] },
  filesExists: { needs: null, hosts: ['page', 'program', 'background'] },
  /** What survives a crash of a file's unsaved edits, on the file's machine: read, kept (`text`), dropped (`text: null`). */
  filesDraft: { needs: null, machine: 'place' },
  filesWriteText: { needs: null, hosts: ['page', 'program', 'background'] },
  /**
   * Files across every chat the reader is in (gugu-supabase 20261017002319): found by a piece of their path, and the ones
   * this person opened last. `files:read` already reads any chat they are in, so it is the same consent.
   */
  filesSearch: { needs: 'files:read' },
  filesRecent: { needs: 'files:read' },
  filesCreate: { needs: 'files:write', machine: 'place' },
  filesViewPreferences: { needs: 'files:read', hosts: ['page', 'phone'] },
  filesRemove: { needs: 'files:write', machine: 'place' },
  filesRename: { needs: 'files:write', machine: 'place' },
  /** 「设为临时 / 一直保留」: the person's own upload, from the page they act in (an App's program has no say in it). */
  filesKeep: { needs: 'files:write', hosts: ['page', 'phone'] },
  /** 子文件夹: a folder made (all the way down; one already there is answered), and a file or folder moved into another. */
  filesMkdir: { needs: 'files:write', machine: 'place' },
  filesMove: { needs: 'files:write', machine: 'place' },
  /** A chat folder's rules: read by whoever reads its files, replaced by whoever may write them (the database says who). */
  filesRules: { needs: 'files:read' },
  filesSetRules: { needs: 'files:write' },
  /** One part of a file going into a working copy (`files.upload` with bytes): where the working copy is, however large the file. */
  filesWriteChunk: { needs: 'files:write', machine: 'place' },
  /** A working copy's file or folder shown in this computer's file manager. */
  filesReveal: { needs: 'files:read', hosts: ['page'] },
  /** 「用 VS Code 打开」: the programs of this computer a file can be opened in, and opening it in one. */
  filesOpenInApps: { needs: 'files:read', hosts: ['page'] },
  filesOpenIn: { needs: 'files:read', gesture: true, hosts: ['page'] },
  filesTerminalOffer: { needs: 'files:read', hosts: ['page'] },
  filesOpenTerminal: { needs: 'files:read', gesture: true, hosts: ['page'] },
  /** A `files.download` under way stopped: what it had saved goes. */
  filesDownloadStop: { needs: null, hosts: ['page'] },
  /**
   * A stored file's content replaced: the same file, its new content (G1). Gated like open read-write: the file the host
   * handed this page needs nothing, any other `files:write` (checked in `app-files.ts`).
   */
  filesReplace: { needs: null },
  /**
   * Whether whoever reads may delete each file: asked as a file's menu opens, for that file (a list never carries it), or
   * by a program for the files it is about to delete, all at once (the folder App's delete with item_ids).
   */
  filesCanDelete: { needs: 'files:read' },
  /** A writable copy of a chat file (a read-only one's way to change): read like opening it, made like `filesCreate`. */
  filesCopy: { needs: 'files:write' },
  /** Hear (or stop hearing) that files changed in one place: `files.onChanged(place, fn)`, the `filesChanged` event. */
  filesWatch: { needs: 'files:read' },
  /**
   * Upload bytes the caller has — a page, a background page, an App's program (G5) — or files the person picks in the
   * host's picker (a page's, only inside a gesture: `callRefusal`). The credential stays in main (真源 §2.4).
   */
  filesUpload: { needs: 'files:write', gesture: (args) => args.pick === true },
  /** Save a file to disk through the host's save dialog, inside a gesture. Gated like open. */
  filesDownload: { needs: null, gesture: true, hosts: ['page', 'phone'] },
  /**
   * API 23: 「转发」 files — the host's forward page for them (the person picks the chats there; the page learns nothing of
   * them). Inside a gesture; gated like download: forwarding a reference needs no more than reading it.
   */
  filesForward: { needs: null, gesture: true, hosts: ['page', 'phone'] },
  /**
   * 「用 X 打开」: open a file with the App the person uses for it where it lives (the claims in `opensFiles.chat` or
   * `opensFiles.session`, 「用哪个打开」 when several). Inside a gesture; gated like download. `peek` (G1): beside the
   * page that asked, in its slot, the page left as it is — a chat file nobody opens in the host's preview there.
   */
  filesOpenWith: { needs: null, gesture: true, hosts: ['page', 'phone'] },
  /**
   * Bring a message into view: its chat opens, scrolled to it (the files' source messages, 真源 §2.4) — any chat the
   * person is in, wherever the page is. Inside a gesture; the page learns nothing about the message.
   */
  showMessage: { needs: null, gesture: true, hosts: ['page', 'phone'] },
  /**
   * Bring a session into view, as a click on its row in the task list does — one of this computer's, or one of another
   * computer's the list shows (#6264) — wherever the page is. Its id as `ctx.session.id`, `listAgents`' `sessionId` and a
   * tool call's `call.session` give it. Inside a gesture; the page learns nothing about the session. `peek` (G1): its own
   * session page beside the page that asked, instead.
   */
  showSession: { needs: null, gesture: true, hosts: ['page', 'phone'] },
  /**
   * The person clicked a link of gugu's own in the page (what `linkTo` makes): it opens through the one opener a link
   * from outside gugu takes. Public on `window.gugu`; the runtime also sends a real click on an
   * `<a>`; a page script that moves `location` is still stopped at `will-navigate`, and any other link is still refused.
   */
  openLink: { needs: null, gesture: true, hosts: ['page', 'phone'] },
  /**
   * Put text on the system clipboard (`gugu.clipboard.writeText`). No capability, as on the
   * web: it needs the person's gesture — read where a page script cannot fake it (`CallRefusalCaller`)
   * — and it only ever writes. It exists because a sandboxed frame on
   * WebView 133 offers no copy menu at all (真源 §4, L1 T3).
   */
  clipboardWriteText: { needs: null, gesture: true, hosts: ['page', 'phone'] },
} as const satisfies Record<string, VerbFacts>;

export type ExtensionBridgeMethod = keyof typeof BRIDGE_VERBS;

/** The verbs whose row says `machine`: read off the table, so a row is the one place that makes a verb follow the session's machine. */
export type MachineVerb = { [K in ExtensionBridgeMethod]: (typeof BRIDGE_VERBS)[K] extends { machine: true } ? K : never }[ExtensionBridgeMethod];

/** The verbs whose row says `machine: 'place'`: done on the machine of the working copy a call names. */
export type PlaceVerb = { [K in ExtensionBridgeMethod]: (typeof BRIDGE_VERBS)[K] extends { machine: 'place' } ? K : never }[ExtensionBridgeMethod];


/** A verb's row, or undefined for a name that is not one. */
export function verbFacts(method: string): VerbFacts | undefined {
  return Object.hasOwn(BRIDGE_VERBS, method) ? BRIDGE_VERBS[method as ExtensionBridgeMethod] : undefined;
}

/**
 * Whether this call has to come inside the person's gesture (`VerbFacts.gesture`). Each host asks once, where a call
 * arrives, with the activation it read there — before anything is awaited: the activation lapses.
 */
export function needsGesture(method: string, args: unknown): boolean {
  const gesture = verbFacts(method)?.gesture;
  return gesture === true || (typeof gesture === 'function' && gesture((args ?? {}) as Record<string, unknown>));
}

/** The capability this call needs, by its verb's row (for `dispatch`, by the target it names). */
function capabilityNeeded(facts: VerbFacts, args: unknown): ExtensionCapability | null {
  return typeof facts.needs === 'function' ? facts.needs((args ?? {}) as Record<string, unknown>) : facts.needs;
}

/** A call made outside the gesture it needs, refused — in these words on every host. */
export function gestureRefusal(method: string): { code: 'denied'; message: string } {
  return { code: 'denied', message: `${method} needs a gesture from the person: call it from a click or key handler` };
}

const HOST_WORDS = { page: 'a page', phone: "a phone's page", background: 'the background page', program: 'a program' } as const;

/**
 * Who is calling, as the verb's row needs to know it. A page's `gesture` is a fact, never the page's word: whether the
 * person's input landed in that App's own surface within the activation window, read by the host's code at the edge of
 * that surface where no App script reaches — the desktop's preload, in the page's isolated world; the phone's gate
 * document, the App frame's parent in an origin of its own (gate.ts). Every host reads it there and hands it here.
 */
export type CallRefusalCaller =
  | { kind: 'page' | 'phone'; has: (capability: ExtensionCapability) => boolean; gesture: boolean; widget: boolean; decorative?: boolean }
  | { kind: 'background' | 'program'; has: (capability: ExtensionCapability) => boolean };

/**
 * Whether this caller may make this call at all, by the verb's row — said in the same words on every host (the desktop's
 * main, the phone's host): a verb that is no verb, one this host has not (`hosts`), one whose capability this App
 * has not (`needs`), and one outside the gesture it needs. Null: it may.
 */
export function callRefusal(
  method: string,
  args: unknown,
  caller: CallRefusalCaller,
): { code: 'invalid' | 'denied'; message: string } | null {
  const facts = verbFacts(method);
  if (!facts) return { code: 'invalid', message: `Unknown method: ${method}` };
  // Not on its `gugu` at all (`typeof gugu.x`): only a caller that went around its host gets here.
  if (facts.hosts && !facts.hosts.includes(caller.kind)) return { code: 'invalid', message: `${method}: ${HOST_WORDS[caller.kind]} has none` };
  // Named so the author can see which declaration is missing (or was taken back) instead of guessing why a call stopped working.
  const needs = capabilityNeeded(facts, args);
  if (needs !== null && !caller.has(needs)) return { code: 'denied', message: `Not permitted: this App does not have "${needs}"` };
  const page = caller.kind === 'page' || caller.kind === 'phone' ? caller : null;
  if (page?.decorative
    && (needsGesture(method, args) || ['appSurfacePost', 'modalOpen', 'modalKey', 'projectionSend', 'openLink'].includes(method))) {
    return { code: 'denied', message: 'A decorative surface cannot receive input, request focus or forward a person’s actions' };
  }
  // Only a page has a gesture: the background page and a program never make a call that needs one.
  if (!page?.gesture && (needsGesture(method, args) || (page?.widget && method === 'dispatch'))) return gestureRefusal(method);
  return null;
}

/**
 * Every code a verb's failure carries out to the App (`error.code`), in the words the App guide gives it: one list, which the
 * answer's type and the runtime's `GuguErrorCode` are made of. An App branches on the code, never on the message.
 */
export const BRIDGE_ERRORS = {
  denied: 'a permission you have not got (or had taken back), a click or key missing, or not the reader\'s to do. A folder rule says so in `detail`',
  invalid: 'the call is wrong: the message says how',
  failed: 'anything else',
  'not-found': 'not there, or not yours to see',
  ambiguous: 'a name several files have, or an `old` text found more than once',
  'name-taken': 'a file of that folder has the name, in any case',
  'read-only': 'the file refuses every change: `files.copy` it',
  'content-changed': 'it changed since you read it: read again, merge, save',
  'too-large': 'over the limit: an upload 25 MB, a forward from a working copy 512 MiB, a call to another computer 1 MB, an App data file 8 MB',
  'rate-limited': 'too often: later ones go through',
  unavailable: 'it is there, but cannot be reached or read now: try later. A call to another computer may still have run. With `detail.reason` `transfer-full` a transfer allowance is used up (`detail.scope`, `detail.kind`): asking again before it resets gets the same answer, so do not retry it on your own. With `detail.reason` `no-live-documents` the requested file needs a document service that this installation does not run. Do not retry. Markdown documents open as read-only snapshots here',
  'not-installed': 'that computer has not got your App',
  'version-mismatch': 'that computer has another version of it',
  'machine-outdated': 'that computer\'s gugu is too old for the call; `detail.machine` names it, and gugu offers the update',
  elsewhere: 'the file is on another computer, with nothing here to open it through',
} as const;
export type BridgeErrorCode = keyof typeof BRIDGE_ERRORS;

/**
 * What a failure says beyond its code, for an App to branch on without reading the sentence: `reason` names which refusal
 * of that code it was (`invalid` → `folder`, `live-text-file`, `expected-updated-at`; `content-changed` → `replaced-since`
 * with the file's `name`, `now` and `expected`, `old-not-found`; `ambiguous` → `old-matches-many`; `unavailable` →
 * `transfer-full`, a used-up transfer allowance, with its `scope` (account, group, global) and `kind` (download, storage):
 * not to be retried on its own, only when the person asks again after the allowance resets; `no-live-documents`, a
 * document `files.open` cannot open live on an installation with no document service: not to be retried at all),
 * plus the numbers it is about.
 */
export type ErrorDetail = { reason: string } & Record<string, string | number>;

/**
 * A thrown error as it is carried out to the App: its code — any other is `failed` — its message, and its `detail` when it
 * has one. Pages, background pages and programs answer through this.
 */
export function bridgeFailure(error: unknown): { code: BridgeErrorCode; message: string; detail?: ErrorDetail } {
  const { code, detail } = (error ?? {}) as { code?: unknown; detail?: unknown };
  // A used-up transfer allowance (`@@@transfer-full`), however deep it came: `unavailable`, with which one in its detail.
  const full = transferBudgetFull(error);
  if (full) return { code: 'unavailable', message: error instanceof Error ? error.message : String(error), detail: { reason: 'transfer-full', ...full } };
  return {
    code: typeof code === 'string' && Object.hasOwn(BRIDGE_ERRORS, code) ? (code as BridgeErrorCode) : 'failed',
    message: error instanceof Error ? error.message : String(error),
    ...(detail && typeof detail === 'object' && typeof (detail as ErrorDetail).reason === 'string' ? { detail: { ...(detail as ErrorDetail) } } : {}),
  };
}

/** `gugu.clipboard.writeText`: a copy of a whole large file still fits; a runaway loop does not. */
const CLIPBOARD_MAX_CHARS = 8 * 1024 * 1024;

type BoundedVerb = 'setTabTitle' | 'setTabBadge' | 'clipboardWriteText';

/**
 * What the host takes of a page's argument for the verbs it bounds itself — one rule for the desktop's bridge and the
 * phone's host (L11 B3): a title is at most 48 characters (a longer one pushes the tab strip apart — a way to draw over
 * the host's own chrome), a badge 8 (a number stays a number; nothing clears it), the clipboard's text a string of at
 * most CLIPBOARD_MAX_CHARS. What cannot be taken is refused `invalid`, in the words the page is told.
 */
export function pageArgument(method: 'setTabTitle' | 'clipboardWriteText', args: Record<string, unknown>): string;
export function pageArgument(method: 'setTabBadge', args: Record<string, unknown>): string | number | null;
export function pageArgument(method: BoundedVerb, args: Record<string, unknown>): string | number | null {
  const invalid = (message: string) => Object.assign(new Error(message), { code: 'invalid' as const });
  switch (method) {
    case 'setTabTitle': {
      const title = String(args.title ?? '').trim();
      if (!title) throw invalid('Title is required');
      return title.slice(0, 48);
    }
    case 'setTabBadge': {
      const raw = args.badge;
      return raw === null || raw === undefined ? null : typeof raw === 'number' ? raw : String(raw).slice(0, 8);
    }
    case 'clipboardWriteText': {
      const text = args.text;
      if (typeof text !== 'string' || text.length > CLIPBOARD_MAX_CHARS) {
        throw invalid(`clipboard.writeText takes a string of at most ${CLIPBOARD_MAX_CHARS} characters`);
      }
      return text;
    }
  }
}


export interface ExtensionBridgeRequest {
  method: string;
  args?: unknown;
  /** Read by the preload in the page's world as the call left it (`CallRefusalCaller`); the page never sets it. */
  gesture?: boolean;
}

/**
 * Failures are values, not thrown strings: an extension has to be able to tell
 * "you did not ask for this" apart from "that file is not there", and act
 * differently. `denied` is the only one that means the user said no.
 */
export type ExtensionBridgeResponse =
  | { ok: true; value: unknown }
  | {
      ok: false;
      code: BridgeErrorCode;
      message: string;
      detail?: ErrorDetail;
    };

/** A preload argument of an App page held in a view of its own (`app-page-views.ts`), not a `<webview>`. */
export const APP_PAGE_VIEW_ARGUMENT = '--gugu-app-page-view';
