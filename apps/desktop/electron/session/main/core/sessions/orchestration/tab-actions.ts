import { requireAgentFileAccess } from '@gugu/core/local/state/agentFileBoundary';
import { tabHygiene, type TabHygieneResult } from '../tab-hygiene';
import { parseGuguLink } from '@gugu/core/shared/ui/guguLink';
import { resolveWorkspace } from '@main/core/projects/utils';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { canonicalPath, inWorkingCopy } from '@gugu/session-core/files';
import { events } from '@main/lib/events';
import { normalizeBrowserUrl } from '@shared/browser';
import { fileUrlToMachinePath } from '@shared/preview/remote-page-url';
import { claimedSuffixes, declaredContexts, extensionTabKind, parseExtensionTabKind, type ExtensionManifest } from '@shared/extensions/manifest';
import { fileOpenersFor } from '@shared/extensions/file-openers';
import {
  sessionOpenBrowserInPaneChannel,
  sessionCancelBrowserAcquireChannel,
  sessionOpenBrowserInPaneResultChannel,
  sessionOpenAppInPaneChannel,
  sessionOpenAppInPaneResultChannel,
  sessionOpenFileInPaneChannel,
  sessionOpenFileInPaneResultChannel,
  sessionManageTabsChannel,
  sessionManageTabsResultChannel,
} from '@shared/events/appEvents';
import { recordSessionOutput } from '../session-outputs';
import {
  REMOTE_PANE_PAGE_NOT_FILE,
  describePageOutsideWorkspace,
  REMOTE_PANE_NO_APPS,
  remotePaneQueuedNote,
  describeOutsideWorkspace,
  type RemotePaneRoute,
} from '../../session-timeline/remote-pane';
import { requestPaneOpen } from '../session-pane-open';
import type { SessionPaneTab } from '@gugu/session-core/session-record/contract';
import type { SessionAction, SessionCallerContext } from './types';
import { callerRow } from './rows';

/**
 * What this caller may open is the browser pane's own judgement — ❌ 别在这儿另写一套
 * scheme 判断。两套判断迟早分岔，届时 agent 被拒的地址正是用户手输能开的地址。
 *
 * `file:` is allowed on purpose. This same capability already opens read-only files from
 * outside the workspace through `path`; refusing to *render* a local page it can already
 * *read* would be one product contradicting itself. (The extension bridge does keep
 * extensions off `file:` — that rationale is about untrusted third-party HTML in a
 * sandbox and does not transfer to this caller.)
 *
 * Search queries stay off: an agent names a target, it does not type into a search box.
 */
function normalizeOpenInTabUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) throw new Error('url is required');
  const normalized = normalizeBrowserUrl(trimmed, {
    allowFileUrls: true,
    allowSearchQueries: false,
  });
  if (!normalized.ok) {
    throw new Error(`cannot open this url (${normalized.reason}): ${trimmed}`);
  }
  return normalized.url;
}

/**
 * The caller's own session and its mounted workspace, or a loud reason there is none.
 *
 * Every `open_in_tab` target needs this same answer — even the two that never touch the
 * file system, because the target is "this caller's pane" and a closed session has none.
 */
export async function requireCallerWorkspace(context: SessionCallerContext, signal?: AbortSignal) {
  const caller = await callerRow(context);
  signal?.throwIfAborted();
  if (caller.archivedAt) throw new Error('current session is closed');
  if (!caller.workspaceId || caller.workspaceId !== context.workspaceId) {
    throw new Error('current session workspace is not ready');
  }
  const workspace = await resolveWorkspace(context.projectId, caller.workspaceId);
  if (!workspace) throw new Error('current session workspace is not mounted');
  return workspace;
}

/**
 * #6264 咕咕 server 没有窗口:`open_in_tab` 不问本机渲染层(那里没有人,只会干等 10 秒超时),而是交给
 * 正看着这条会话的桌面(remote-pane.ts)。只在 server 上装(embedded-boot);桌面上始终是 null,走本机面板。
 */
type RemotePaneOpener = Pick<RemotePaneRoute, 'open' | 'watching'>;
export let remotePaneOpener: RemotePaneOpener | null = null;

export function setRemotePaneOpener(opener: RemotePaneOpener | null): void {
  remotePaneOpener = opener;
}

/**
 * #1607 On a desktop: the other computers showing a task that runs here (a task started on another computer to run on
 * this one). Every machine records them (embedded-boot, device-pane-relay); an App's task page goes to them as well as to
 * this window, so the person sees it where they are looking.
 */
type RemoteSessionViewers = Pick<RemotePaneRoute, 'open' | 'watching'>;
let remoteSessionViewers: RemoteSessionViewers | null = null;

export function setRemoteSessionViewers(viewers: RemoteSessionViewers | null): void {
  remoteSessionViewers = viewers;
}

let appManifestOf: (id: string) => ExtensionManifest | undefined;
export const setTabAppManifestReader = (read: typeof appManifestOf): void => { appManifestOf = read; };
type OpenInTabIntent = 'preview' | 'pinned';
/** 没人看着、已攒下:tab 下次有人打开这条会话时出现。 */
type QueuedOpen = { opened: false; queued: true; intent: OpenInTabIntent; note: string };

export async function openFileInTab(
  context: SessionCallerContext,
  action: Extract<SessionAction, { action: 'open_in_tab'; path: string }>,
  signal?: AbortSignal,
): Promise<TabHygieneResult & (
  | { opened: true; path: string; opened_with?: string; intent: OpenInTabIntent }
  | (QueuedOpen & { path: string })
)> {
  signal?.throwIfAborted();
  const workspace = await requireCallerWorkspace(context, signal);

  const requestedPath = action.path.trim();
  if (!requestedPath) throw new Error('path is required');
  // Where the agent's path enters: one spelling from here on (`@@@canonical-path`), the one its tab, card and output carry.
  const absolutePath = canonicalPath(path.isAbsolute(requestedPath) ? requestedPath : path.join(workspace.path, requestedPath));
  const inWorkspace = inWorkingCopy(workspace.path, absolutePath) !== null;
  await requireAgentFileAccess(absolutePath);
  const stat = await workspace.fileSystem.stat(absolutePath);
  signal?.throwIfAborted();
  if (!stat.success) {
    throw new Error(stat.error.message || `file does not exist: ${requestedPath}`);
  }
  if (stat.data.type !== 'file') throw new Error(`path is not a file: ${requestedPath}`);
  const tabKind = action.app_tab ? claimingTab(action.app_tab.trim(), absolutePath) : undefined;

  if (remotePaneOpener) {
    if (tabKind) throw new Error(REMOTE_PANE_NO_APPS);
    // 桌面那一格只读得到会话工作目录里的文件(远端工作区的边界):目录外的当场说清,❌ 推过去再开出一个打不开的 tab。
    if (!inWorkspace) throw new Error(describeOutsideWorkspace(workspace.path));
    const outcome = await remotePaneOpener.open(
      context.sessionId,
      { kind: 'file', path: absolutePath },
      action.intent,
      signal
    );
    // 攒着等人来看的也算打开过:人回来时它就在「输出」里(session-outputs.ts)。
    await recordSessionOutput(context.sessionId, { kind: 'file', path: absolutePath });
    return 'queued' in outcome
      ? { opened: false, queued: true, path: absolutePath, intent: action.intent, note: remotePaneQueuedNote(outcome) }
      : { opened: true, path: absolutePath, intent: action.intent, ...tabHygiene(outcome.tabs) };
  }

  // ❌ 宿主不决定「用什么打开这个文件」—— 那是解析层的事,住在 renderer 里,人点和 agent
  // 穿过同一个函数。宿主只验证路径,然后如实转述 renderer 实际开成了什么。在这里再判一次
  // 就是把同一条规则写成两份,今天一致,改一边就分岔。
  const ack = await requestPaneOpen(sessionOpenFileInPaneResultChannel, 'file', (requestId) => {
    events.emit(sessionOpenFileInPaneChannel, {
      requestId,
      projectId: context.projectId,
      sessionId: context.sessionId,
      path: absolutePath,
      external: !inWorkspace,
      intent: action.intent,
      ...(tabKind ? { tabKind } : {}),
    });
  }, signal);

  await recordSessionOutput(context.sessionId, { kind: 'file', path: absolutePath });
  // Reported, never predicted: an agent that cannot tell a spreadsheet tab from a plain
  // file tab will describe the screen wrongly to the person looking at it.
  return ack.openedWith
    ? { opened: true, path: absolutePath, opened_with: ack.openedWith, intent: action.intent, ...tabHygiene(ack.tabs) }
    : { opened: true, path: absolutePath, intent: action.intent, ...tabHygiene(ack.tabs) };
}

/**
 * An App's `gugu.files.openWith({ session, id })` (真源原则 13): a file of that session's working copy opens in its pane by
 * the resolver a click goes through — or, with `ask`, every App that opens it and the person picks. Reported, not
 * predicted; refused when the person did not pick.
 */
export async function openSessionFileForApp(input: { projectId: string; sessionId: string; path: string; ask: boolean }): Promise<string | null> {
  const ack = await requestPaneOpen(sessionOpenFileInPaneResultChannel, 'file', (requestId) => {
    events.emit(sessionOpenFileInPaneChannel, {
      requestId,
      projectId: input.projectId,
      sessionId: input.sessionId,
      path: input.path,
      external: false,
      intent: 'pinned',
      ...(input.ask ? { ask: true } : {}),
    });
  });
  await recordSessionOutput(input.sessionId, { kind: 'file', path: input.path });
  return ack.openedWith ?? null;
}

/**
 * 摩擦单 F122「Open it with X」: the tab named with a path is installed and claims that file in a session — the same claim the
 * person's own「用哪个打开」lists Apps by (`fileOpenersFor`). One that does not is told what it does claim.
 */
function claimingTab(requestedKind: string, absolutePath: string): string {
  const parsed = parseExtensionTabKind(requestedKind);
  if (!parsed) throw new Error(`app_tab must be "<App id>.<tab name>": ${requestedKind}`);
  const manifest = appManifestOf(parsed.extensionId);
  if (!manifest) throw new Error(`no installed App with id: ${parsed.extensionId}`);
  if (fileOpenersFor(absolutePath, [manifest], 'session').some((opener) => opener.tabKind === requestedKind)) return requestedKind;
  const tab = manifest.contributes.tabs.find((entry) => entry.name === parsed.tabName);
  const claims = tab ? claimedSuffixes(tab, 'session') : [];
  throw new Error(`${requestedKind} does not open this file: in a session it opens ${claims.length > 0 ? claims.join(', ') : 'no files'}`);
}

/**
 * #7191 给会话的 agent 开一个浏览器页签(它要操作网页而这条会话还一个页签都没有时)。
 * 与 `open_in_tab` 走同一条「请会话页打开、等它回话」的路,❌ 另起一条:开在哪、并排规则、
 * 会话页没挂着时先准备它,全都一样。没有窗口的咕咕 server 上没有页签可操作 —— 说出来,❌ 干等超时。
 */
export async function openSessionBrowserPane(
  target: { projectId: string; sessionId: string },
  url: string | undefined,
  signal?: AbortSignal,
  /** A browser tab of this session the caller named (App API `pages.acquire({ tab })`). */
  tabId?: string,
  newTab?: boolean,
): Promise<string> {
  signal?.throwIfAborted();
  if (remotePaneOpener) throw new Error('this computer has no window: the browser tools only work for sessions on a desktop');
  const normalized = !url || url === 'about:blank' ? 'about:blank' : normalizeOpenInTabUrl(url);
  let acquisitionId: string | undefined;
  const ack = await requestPaneOpen(sessionOpenBrowserInPaneResultChannel, 'browser page', (requestId) => {
    acquisitionId = requestId;
    events.emit(sessionOpenBrowserInPaneChannel, {
      requestId,
      projectId: target.projectId,
      sessionId: target.sessionId,
      url: normalized,
      intent: 'pinned',
      acquire: { tabId, createIfMissing: url !== undefined && tabId === undefined, newTab, deadline: Date.now() + 9_000 },
    });
  }, signal).catch((error: unknown) => {
    if (acquisitionId) events.emit(sessionCancelBrowserAcquireChannel, { requestId: acquisitionId });
    throw error;
  });
  if (!ack.browserId) throw new Error('the session pane did not identify the browser tab it restored');
  // 空白页不是产出(会话还没有页签时先开的那一页);只记这一次新开出来的页。
  if (ack.created && normalized !== 'about:blank') await recordSessionOutput(target.sessionId, { kind: 'page', url: normalized });
  return ack.browserId;
}

/** Close the browser tab holding this page: an App closing the page it was lent (Browser Use's `browser_close`). */
export async function closeSessionBrowserPane(target: { projectId: string; sessionId: string }, browserId: string, signal?: AbortSignal): Promise<void> {
  await requestPaneOpen(sessionManageTabsResultChannel, 'browser page', (requestId) => {
    events.emit(sessionManageTabsChannel, { requestId, projectId: target.projectId, sessionId: target.sessionId, browserId });
  }, signal);
}

/**
 * #1607 node 5: on a Gugu server, a task's page (its headless Chromium's) is shown on the desktop watching this task, in
 * that session's browser cell, where the person can take it over. Not on a computer with windows: there the page is in
 * its own tab already. A desktop that is not watching gets it when it opens the task (the relay queues it).
 */
export async function showSessionAppPageOnDesktop(sessionId: string, signal?: AbortSignal): Promise<void> {
  if (!remotePaneOpener) return;
  await remotePaneOpener.open(sessionId, { kind: 'task-page' }, 'pinned', signal);
}

/** On a Gugu server: the tabs beside this session on the desktop showing it, after closing `close`. None while nobody shows it. */
export async function desktopSessionTabs(sessionId: string, signal: AbortSignal, close?: string): Promise<SessionPaneTab[]> {
  if (!remotePaneOpener?.watching(sessionId)) return [];
  const result = await remotePaneOpener.open(sessionId, close === undefined ? { kind: 'tabs' } : { kind: 'close-tab', tabId: close }, 'pinned', signal);
  return 'tabs' in result ? result.tabs ?? [] : [];
}

/** A `file:` page an agent names, in its one spelling (`@@@canonical-path`) — its card and output then match the file's. */
function canonicalFileUrl(url: string): string {
  if (!url.startsWith('file:')) return url;
  const named = fileUrlToMachinePath(url);
  if (!named) return url;
  const parsed = new URL(url);
  return `${pathToFileURL(canonicalPath(named)).href}${parsed.search}${parsed.hash}`;
}

export async function openBrowserInTab(
  context: SessionCallerContext,
  action: Extract<SessionAction, { action: 'open_in_tab'; url: string }>,
  signal?: AbortSignal,
): Promise<TabHygieneResult & ({ opened: true; url: string; intent: OpenInTabIntent } | (QueuedOpen & { url: string }))> {
  signal?.throwIfAborted();
  const workspace = await requireCallerWorkspace(context, signal);

  // A file of a group (`gugu-file://<itemId>`, 摩擦单 F10) is no page to load: the window opens it in its group, where
  // the person is taken — the same as a click on that link in the chat. It goes the browser request's way there, with the
  // place a pill's link points at (`#…`) kept: the App that opens it is taken there too.
  const resource = parseGuguLink(action.url);
  const url = resource ? action.url : canonicalFileUrl(normalizeOpenInTabUrl(action.url));
  if (remotePaneOpener) {
    // localhost 的端口由桌面那一格经 SSH 转过去(remote-browser-tab);公网地址直接加载;
    // `file:` 网页由桌面那一格经会话工作区的读文件动词取来渲染 —— 只认工作目录里的文件,先在这里核清楚。
    if (url.startsWith('file:')) await requireRemotePageFile(workspace, url, signal);
    const outcome = await remotePaneOpener.open(context.sessionId, { kind: 'browser', url, ...(resource ? { linkTarget: resource } : {}) }, action.intent, signal);
    if (!resource) await recordSessionOutput(context.sessionId, { kind: 'page', url });
    return 'queued' in outcome
      ? { opened: false, queued: true, url, intent: action.intent, note: remotePaneQueuedNote(outcome) }
      : { opened: true, url, intent: action.intent, ...tabHygiene(outcome.tabs) };
  }
  const ack = await requestPaneOpen(sessionOpenBrowserInPaneResultChannel, 'browser URL', (requestId) => {
    events.emit(sessionOpenBrowserInPaneChannel, {
      requestId,
      projectId: context.projectId,
      sessionId: context.sessionId,
      url,
      ...(resource ? { linkTarget: resource } : {}),
      intent: action.intent,
    });
  }, signal);
  // 群文件夹里的文件开在它的群里,它在那里有自己的位置,❌ 记成这条会话的产出。
  if (!resource) await recordSessionOutput(context.sessionId, { kind: 'page', url });
  return { opened: true, url, intent: action.intent, ...tabHygiene(ack.tabs) };
}

/**
 * #6264 咕咕 server 上 `file:` 网页的前置核对:桌面那一格只取得到会话工作目录里的文件(读文件动词的边界),
 * 目录外的 / 不存在的 / 不是文件的当场说清,❌ 推过去再开出一个打不开的页。
 */
async function requireRemotePageFile(
  workspace: NonNullable<Awaited<ReturnType<typeof resolveWorkspace>>>,
  url: string,
  signal?: AbortSignal
): Promise<void> {
  const named = fileUrlToMachinePath(url);
  if (!named) throw new Error(REMOTE_PANE_PAGE_NOT_FILE);
  const file = canonicalPath(named);
  if (inWorkingCopy(workspace.path, file) === null) throw new Error(describePageOutsideWorkspace(workspace.path));
  const stat = await workspace.fileSystem.stat(file);
  signal?.throwIfAborted();
  if (!stat.success || stat.data.type !== 'file') throw new Error(REMOTE_PANE_PAGE_NOT_FILE);
}

export async function openAppInTab(
  context: SessionCallerContext,
  action: Extract<SessionAction, { action: 'open_in_tab'; app_tab: string }>,
  signal?: AbortSignal,
): Promise<TabHygieneResult & ({ opened: true; app_tab: string; intent: OpenInTabIntent } | (QueuedOpen & { app_tab: string }))> {
  signal?.throwIfAborted();
  await requireCallerWorkspace(context, signal);

  // Verified against what is actually installed, the way a path is verified against the
  // real file system. An unchecked kind reaches the pane as an unknown runtime kind and
  // renders an unavailable tab — a tab that opened, so a reported success, showing nothing.
  const requestedKind = action.app_tab.trim();
  if (!requestedKind) throw new Error('app_tab is required');
  const parsed = parseExtensionTabKind(requestedKind);
  if (!parsed) {
    throw new Error(`app_tab must be "<App id>.<tab name>": ${requestedKind}`);
  }
  const manifest = appManifestOf(parsed.extensionId);
  if (!manifest) throw new Error(`no installed App with id: ${parsed.extensionId}`);
  const tab = manifest.contributes.tabs.find((entry) => entry.name === parsed.tabName);
  if (!tab) {
    throw new Error(`App ${parsed.extensionId} contributes no tab named: ${parsed.tabName}`);
  }
  // A tab that opens files has no tab of its own (摩擦单 F95): it opens for a file. Opened bare it would be a page with no
  // file, its App erring on screen, closed again at once — said here instead, with the way to open it (摩擦单 F105).
  const contexts = declaredContexts(tab);
  if (contexts.length > 0) {
    const how = contexts.map((where) =>
      where === 'session' ? 'a file of this session: session_open_in_tab path=<the file>' : "a group's file: session_open_in_tab url=<its gugu-file:// link>",
    );
    throw new Error(`${requestedKind} opens files and has no tab of its own; open the file instead — ${how.join('; ')}`);
  }
  if (remotePaneOpener && action.phone) throw new Error('A phone-width tab is worked where it is drawn: this session runs on a computer without a window');
  if (remotePaneOpener) {
    // #1607 A Gugu server has no window: the desktop showing this task draws the App's page, its program runs here.
    const outcome = await remotePaneOpener.open(context.sessionId, { kind: 'app-tab', tabKind: requestedKind }, action.intent, signal);
    return 'queued' in outcome
      ? { opened: false, queued: true, app_tab: requestedKind, intent: action.intent, note: remotePaneQueuedNote(outcome) }
      : { opened: true, app_tab: requestedKind, intent: action.intent, ...tabHygiene(outcome.tabs) };
  }
  const ack = await requestPaneOpen(sessionOpenAppInPaneResultChannel, 'App tab', (requestId) => {
    events.emit(sessionOpenAppInPaneChannel, {
      requestId,
      projectId: context.projectId,
      sessionId: context.sessionId,
      tabKind: requestedKind,
      intent: action.intent,
      phone: action.phone,
    });
  }, signal);
  return { opened: true, app_tab: requestedKind, intent: action.intent, ...tabHygiene(ack.tabs) };
}

/**
 * #7317 Bring up an App's pages that are one per task (`perSession`) in this task, beside the conversation — when the task's
 * agent first uses the App's program (Computer Use's 「电脑」), the way a browser tab comes up for Browser Use. The same
 * request-and-wait as `open_in_tab`; one already open anywhere in the task stays where it is, and the tab the person is
 * looking at stays in front. Resolves with the tab kinds it brought up.
 */
export async function openSessionAppPagesOfApp(
  target: { projectId: string; sessionId: string },
  appId: string,
  signal?: AbortSignal,
): Promise<string[]> {
  const manifest = appManifestOf(appId);
  if (!manifest) throw new Error(`no installed App with id: ${appId}`);
  const kinds = manifest.contributes.tabs.filter((tab) => tab.perSession).map((tab) => extensionTabKind(appId, tab.name));
  for (const tabKind of kinds) {
    // #1607 On a Gugu server the desktop showing this task draws it (or gets it when it opens the task).
    // Not bound to the program's call: once handed over, the desktop opens it whether or not that call is still running
    // (a fast tool call ending first would only drop the reply, and the App would ask again on every call).
    if (remotePaneOpener) {
      await remotePaneOpener.open(target.sessionId, { kind: 'app-tab', tabKind, ifAbsent: true }, 'pinned');
      continue;
    }
    const here = requestPaneOpen(sessionOpenAppInPaneResultChannel, 'App tab', (requestId) => {
      events.emit(sessionOpenAppInPaneChannel, { requestId, ...target, tabKind, intent: 'pinned', ifAbsent: true });
    }, signal);
    // A desktop task watched from another computer: that computer draws it too (the same hand-over as a server's).
    const elsewhere = remoteSessionViewers?.watching(target.sessionId)
      ? remoteSessionViewers.open(target.sessionId, { kind: 'app-tab', tabKind, ifAbsent: true }, 'pinned')
      : null;
    if (!elsewhere) {
      await here;
      continue;
    }
    const opened = await Promise.allSettled([here, elsewhere]);
    const failed = opened.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
    if (failed.length === opened.length) throw failed[0]!.reason;
  }
  return kinds;
}
