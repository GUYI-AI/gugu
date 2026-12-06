import { messageForUser } from '@/lib/userFacingError';
import { notify } from '@/lib/notices';
import type { SessionPaneTab } from '@gugu/session-core/session-record/contract';
import type { TabOpenIntent } from '@shared/view-state';
import { closeSessionPaneTab, sessionPaneTabs } from './session-pane-tabs';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { when } from 'mobx';
import {
  asProvisioned,
  getSessionPageStore,
  getSessionView,
} from '@renderer/features/sessions/stores/session-selectors';
import { sessionConversationTabId } from '../view/session-pane-policy';
import { sessionPaneReady } from '../session-pane-ready';
import { rpc } from '@renderer/lib/ipc';
import { homeDirectory } from '@renderer/lib/machine-paths';
import type { OpenedOutput } from '@gugu/session-chat-ui/opened-outputs';
import { rendererLogger } from '../../../../../lib/log';
import { fileBaseName, isAbsolutePath, isPathInsideWorkspace, resolveWorkspacePath } from './workspace-path';
import { workspaceRegistry } from './workspace-registry';
import type { WorkspaceViewModel } from '@renderer/features/sessions/stores/workspace-view-model';
import { pickSessionOpener } from '@renderer/features/apps/open-with';
import { attachmentOpenTarget } from './attachment-open-target';
import { fileTabTarget, hostFileTabTarget } from '../file-view/file-view-kinds';
import { workspaceRpc } from '@renderer/features/sessions/workspace-backend/workspace-backend';
import type { BrowserTabResource } from '@renderer/features/browser/browser-tab-resource';
import type { FilePlace } from '@gugu/core/shared/ui/guguLink';
import { prepareBackgroundBrowserPage } from '../../live-window/background-browser-page';
import { opensInImageViewer } from '@/lib/imageViewer';
import type { ViewBox } from '@shared/extensions/app-runtime-protocol';
import { beginWorkspaceRead, readWorkspaceBytes, readWorkspaceFileBytes, type BegunRead } from '../workspace-backend/read-workspace-bytes';
import { mimeTypeFromName } from '@gugu/core/shared/imageMime.mjs';

const sessionLog = rendererLogger('gugu-session');

function resolveEditorFilePath(workspacePath: string, filePath: string): string | null {
  const resolvedPath = resolveWorkspacePath(workspacePath, filePath);
  if (isAbsolutePath(filePath) && !isPathInsideWorkspace(workspacePath, resolvedPath)) {
    return null;
  }
  return resolvedPath;
}

/**
 * `~/x` → 家目录下的绝对路径,语义与主进程 `expandAbsoluteOrTildePath` 同一条(只认 `~/` 前缀)。
 * 不展开的话 `~` 会被当工作区相对路径拼成 `<ws>/~/…`,报一条指向不存在位置的误导 toast。
 * 取不到 home 是环境故障:记日志后原样返回,让后续的存在性检查自己 fail loud,❌ 不在这里猜。
 */
async function expandHomeTildePath(filePath: string): Promise<string> {
  if (!filePath.startsWith('~/')) return filePath;
  try {
    // home 在会话内不变:the account's `homeDirectory` replica reads it once (a failed read is read again next time).
    const home = (await homeDirectory.fetch()).replace(/[\\/]+$/, '');
    return `${home}/${filePath.slice(2)}`;
  } catch (error: unknown) {
    // 一次瞬时的 RPC 失败(桥没就绪等)不能污染整个会话:the reading is an error, and the next click reads again.
    sessionLog.warn({ err: String(error), filePath }, 'getHomeDirectory failed; keeping ~ path');
    return filePath;
  }
}

/**
 * 交给系统(openPath)并把失败变成用户看得见的 toast,❌ 不静默吞。
 * 文件页签里「用系统默认程序打开」也走这一条(#7191)。
 */
/**
 * `workspace`:文件在这个工作区里时带上 —— 主进程据此也放行 home 外的工作区(外接盘、/opt…,#7191)。
 * 不带就只认 home 里的路径。
 */
export async function openPathWithFailureToast(
  filePath: string,
  workspace?: { projectId: string; workspaceId: string }
): Promise<void> {
  const result = await rpc.app.openPath(filePath, workspace);
  if (!result.success) {
    sessionLog.error({ err: result.error, filePath }, 'openPath failed');
    notify({ title: translateSessionMessage('sessionError.openFileFailed', { path: '[path]' }), description: messageForUser(result.error), tier: 'error' });
  }
}

/**
 * 目录交给系统文件管理器 —— 与标题栏「打开方式」同一条 `openIn(finder)` 路:
 * 它不带 home jail(`rpc.app.openPath` 有,home 外的工作区目录会被拒)。
 */
async function openDirectoryInFileManager(dirPath: string): Promise<void> {
  const result = await rpc.app.openIn({ app: 'finder', path: dirPath });
  if (!result?.success) {
    sessionLog.error({ err: result?.error, dirPath }, 'openIn(finder) failed');
    notify({ title: translateSessionMessage('sessionError.openFileFailed', { path: '[path]' }), description: messageForUser(result?.error), tier: 'error' });
  }
}

/** `beside`:开在对话右边并排(spec session-page「并排」)—— agent 打开的、从对话里点开的走这条。 */
type FileOpenTarget = 'active' | 'beside';

/**
 * Open a resolved, in-working-copy file in the pane — deciding WHAT opens it.
 *
 * 「用什么打开这个文件」是解析层的事,不归任何一个入口。人点开一个 `.csv` 和 agent 用
 * `open_in_tab` 打开同一个 `.csv`,穿过的必须是这一个函数 —— ❌ 别在调用方各写一遍判断:
 * 两份判断今天一致,改一边就分岔,于是同一个产品对同一个文件给出两个答案。
 *
 * The App that claimed this file type opens it (behavior tab-extensions:「认领某类文件的打开方式」). One claim opens
 * straight away; when several claim it the person picks in 「用哪个打开」 — once, if they tick 「始终用它」 (真源 §2.4,
 * 主人 09-29; open-with.ts). The folder App claims every text file and the file preview reads anything else, so no
 * install can make a file unopenable.
 *
 * Resolves to the extension tab kind that took the file, null when the file preview did,
 * or undefined when the person cancelled 「用哪个打开」 — the caller reports that outcome
 * rather than predicting it.
 */
async function openResolvedFileInPane(
  viewModel: WorkspaceViewModel,
  resolvedPath: string,
  options: { from: string | null; intent?: TabOpenIntent; activate?: boolean; ask?: boolean; place?: { sessionId: string; at: FilePlace }; view?: ImageView }
): Promise<string | null | undefined> {
  const opener = await pickSessionOpener(resolvedPath, options.ask === true);
  if ('cancelled' in opener) return undefined;
  const claim = 'tabKind' in opener ? opener : null;
  // An open of an image nothing claims (the person's, an App's, an agent's): over the session in the image viewer, not a tab.
  if (!claim && options.view && opensInImageViewer(resolvedPath, null)) {
    await viewImages(resolvedPath, options.view);
    return null;
  }
  // A link's place (`path#k=v&…`): the App that opens it is told, as a chat file's pill tells its App — before the tab
  // opens, so a page still opening finds it waiting. The file preview takes no place. Only plain ids cross: the
  // candidate holds the App's manifest.
  if (claim?.candidate && options.place) {
    const { extensionId: appId, tabKind } = claim.candidate;
    const told = await rpc.extensions.sessionFilePlace({ sessionId: options.place.sessionId, filePath: resolvedPath, extensionId: appId, tabKind, at: { ...options.place.at } });
    if (!told.success) throw new Error(`The place in ${resolvedPath} could not be handed to the App that opens it: ${told.error}`);
  }
  const config = { from: options.from, intent: options.intent ?? 'navigate', activate: options.activate };

  if (claim) {
    // Through `paneLayout`, not `activePane`: an extension tab kind is a runtime
    // string (`<id>.<tab>`), which is exactly what the pane layout takes and what
    // the「+ 添加面板」menu already uses to open one. `activePane.open` is typed to
    // the built-in kinds and cannot name one.
    viewModel.paneLayout.open(claim.tabKind, { filePath: resolvedPath }, config);
    return claim.tabKind;
  }

  const target = fileTabTarget(resolvedPath);
  viewModel.paneLayout.open(target.kind, target.args, config);
  return null;
}

/**
 * What an image opens in. `asked`: the path as asked, its place among the images an App page showed
 * (`among`, paths of this working copy, spelled as `asked` is); `origin`: the clicked picture on the window.
 */
type ImageView = { projectId: string; workspaceId: string; asked: string; among?: string[]; origin?: ViewBox; first?: BegunRead };

async function viewImages(resolvedPath: string, view: ImageView): Promise<void> {
  const { workingCopyImageItem, openViewerFromClick } = await import('@/lib/attachmentBytes');
  const at = view.among?.indexOf(view.asked) ?? -1;
  const paths = at >= 0 ? view.among!.filter((path) => opensInImageViewer(path, null)) : [];
  const index = at >= 0 ? paths.indexOf(view.asked) : -1;
  const shown = index >= 0 ? paths.map((path, i) => (i === index ? resolvedPath : path)) : [resolvedPath];
  // The asked image's read, already begun (`@@@first-read-early`), is taken by its first read only.
  let first = view.first;
  const items = shown.map((path, i) => workingCopyImageItem(fileBaseName(path), (progress) => {
    const begun = i === Math.max(0, index) ? first : undefined;
    if (begun) first = undefined;
    return readWorkspaceFileBytes(view.projectId, view.workspaceId, path, true, begun, progress);
  }));
  await openViewerFromClick(items, Math.max(0, index), view.origin);
}

type SessionFileOpenOptions = { intent?: TabOpenIntent; from?: string | null; byHost?: boolean; among?: string[]; origin?: ViewBox };

function fileSourceTab(
  sessionId: string, viewModel: WorkspaceViewModel | null | undefined, beside: boolean | undefined, from: string | null | undefined,
): string | null {
  return from !== undefined ? from
    : beside && viewModel ? sessionConversationTabId(viewModel.paneLayout, sessionId)
      : viewModel?.activePane.resolvedActiveTabId ?? null;
}

function workspaceImageView(
  projectId: string, workspaceId: string, workspace: { path: string }, asked: string,
  options: SessionFileOpenOptions | undefined, first: BegunRead | undefined,
): ImageView {
  // Keep the App's spelling for the clicked item. Retain only paths the workspace read can accept.
  return {
    projectId, workspaceId, asked,
    ...(options?.among ? { among: options.among.flatMap((path) => resolveEditorFilePath(workspace.path, path) ?? []) } : {}),
    ...(options?.origin ? { origin: options.origin } : {}),
    ...(first ? { first } : {}),
  };
}

function beginFileImageRead(projectId: string, workspaceId: string, namedInside: string | null, ask: boolean): BegunRead | undefined {
  return namedInside !== null && !ask && opensInImageViewer(namedInside, null)
    ? beginWorkspaceRead(projectId, workspaceId, namedInside)
    : undefined;
}

async function openSessionFile(
  projectId: string,
  sessionId: string,
  rawFilePath: string,
  target: FileOpenTarget,
  at?: FilePlace,
  ask = false,
  options?: SessionFileOpenOptions
): Promise<string | null | undefined> {
  const provisioned = asProvisioned(getSessionPageStore(projectId, sessionId));
  if (!provisioned) throw new Error('This session has no prepared workspace');
  const workspace = workspaceRegistry.get(projectId, provisioned.workspaceId);
  if (!workspace) throw new Error('This session has no workspace');
  const viewModel = provisioned.viewModel;
  const from = fileSourceTab(sessionId, viewModel, target === 'beside', options?.from);
  const intent = options?.intent ?? 'navigate';
  const filePath = await expandHomeTildePath(rawFilePath);
  const namedInside = resolveEditorFilePath(workspace.path, filePath);
  // An image the viewer shows is begun beside `fileExists`, not after it (`@@@first-read-early`), so a file on another
  // machine has its pixels a round trip sooner. Missing, a folder, or opened by an App: that one range was read for nothing.
  const first = beginFileImageRead(projectId, provisioned.workspaceId, namedInside, ask);
  // The machine says whether the file is in this working copy and in which spelling (`@@@canonical-path`): an absolute
  // path written through an alias (an old transcript's `accounts/<id>/…`) is inside although its letters are not, and
  // the tab is keyed on the machine's spelling, never on the one this link happened to carry.
  const exists = await workspaceRpc(projectId).files.fileExists(
    projectId,
    provisioned.workspaceId,
    namedInside ?? filePath
  );
  if (!exists.success && namedInside === null) {
    await openExternalFilePath(projectId, sessionId, filePath, { from, intent, byHost: options?.byHost });
    return null;
  }
  // Agent output often points at paths that don't exist in the worktree
  // (subdirectory-relative, deleted, etc.) — precheck so we can toast a
  // useful error instead of opening an empty tab.
  if (!exists.success || !exists.data.exists) {
    throw new Error(translateSessionMessage('sessionError.fileNotFound', { path: filePath }));
  }
  // A machine from before it said the spelling answers without it: the path as named, as that machine always took it.
  const resolvedPath = exists.data.path ?? namedInside ?? filePath;
  // 目录交给系统文件管理器开它自己的窗口 —— 塞进编辑器只会开出永远 Loading 的页签。
  if (exists.data.isDirectory) {
    await openDirectoryInFileManager(resolvedPath);
    return null;
  }

  if (!viewModel) throw new Error('This session has no prepared pane');

  return openResolvedFileInPane(viewModel, resolvedPath, {
    from, intent,
    ...(at ? { place: { sessionId, at } } : {}),
    ...(ask ? { ask } : {}),
    view: workspaceImageView(projectId, provisioned.workspaceId, workspace, namedInside ?? resolvedPath, options, first),
  });
}

export async function openFileInSessionEditor(
  projectId: string,
  sessionId: string,
  filePath: string,
  /** `byHost`: an App asked for it (`files.openWith`), not the person's click (`@@@outside-file`). */
  opts?: { beside?: boolean; at?: FilePlace; ask?: boolean; intent?: TabOpenIntent; from?: string | null; byHost?: boolean; among?: string[]; origin?: ViewBox }
): Promise<string | null | undefined> {
  return openSessionFile(projectId, sessionId, filePath, opts?.beside ? 'beside' : 'active', opts?.at, opts?.ask === true, opts);
}

/**
 * 开在对话右边并排(spec session-page「并排」)。聊天里改动卡片上的文件名走这条 —— 原先它在右边另分一格、
 * 多出第二条页签条,正是 owner 说的「一个会话没必要两个 tabs」。
 */
export async function openFileBesideConversation(
  projectId: string,
  sessionId: string,
  filePath: string
): Promise<void> {
  await makeFileLinkHandlers(projectId, sessionId, { beside: true }).onOpenFile(filePath);
}

function openExternalFileTab(
  viewModel: WorkspaceViewModel | undefined,
  filePath: string,
  from: string | null,
  intent: TabOpenIntent,
  opts: { byHost?: boolean } | undefined,
): boolean {
  const target = attachmentOpenTarget(filePath);
  if (target !== 'system') {
    // 没有可用的面板就退到系统默认程序 —— ❌ 不许在这里静默 return。
    // 「未选择项目」建出来的任务没有工作区面板,而它照样附得了文件(#5269)。
    if (viewModel) {
      const tab = opts?.byHost ? hostFileTabTarget(filePath, true) : fileTabTarget(filePath, true);
      viewModel.paneLayout.open(tab.kind, tab.args, { from, intent });
      return true;
    }
  }
  return false;
}

export async function openExternalFilePath(
  projectId: string,
  sessionId: string,
  rawFilePath: string,
  opts?: { beside?: boolean; from?: string | null; intent?: TabOpenIntent; byHost?: boolean }
): Promise<void> {
  // `~/` 展开在这条路同样要做:终端链接检测把 `~/` 前缀标成 external 走到这儿,
  // 不展开的话会拿字面 `~` 开外部页签,而 readExternalFile 只收绝对路径 —— 必然坏页签。
  const provisioned = asProvisioned(getSessionPageStore(projectId, sessionId));
  const viewModel = provisioned?.viewModel ?? getSessionView(projectId, sessionId);
  const from = fileSourceTab(sessionId, viewModel, opts?.beside, opts?.from);
  const intent = opts?.intent ?? 'navigate';
  const filePath = await expandHomeTildePath(rawFilePath);
  // 工作区外的绝对路径先问一句「它是什么」:缺失 → 明确 toast(❌ 不是开出永远 Loading 的
  // 外部 tab);目录 → 系统文件管理器开它本身。stat 不可用(工作区已不在等)按原路由走,
  // ❌ 不因此静默吞掉点开动作。
  if (isAbsolutePath(filePath) && provisioned?.workspaceId) {
    const stat = await rpc.workspace.files
      .statExternalFile(projectId, provisioned.workspaceId, filePath)
      .catch(() => null);
    if (stat?.success) {
      if (!stat.data.exists) {
        notify({ title: translateSessionMessage('sessionError.fileNotFound', { path: filePath }), tier: 'error' });
        return;
      }
      if (stat.data.isDirectory) {
        await openDirectoryInFileManager(filePath);
        return;
      }
    }
  }
  // owner 2026-09-10:「文件我点击可以是 tab 打开吧」——默认开在会话页的一个 tab 里,
  // 画不出来的那几种才交给系统(见 `attachmentOpenTarget`)。
  // An image the person opens from outside the working copy: in the image viewer too, its bytes read as its tab would.
  if (provisioned?.workspaceId && opensInImageViewer(filePath, null)) {
    const { workspaceId } = provisioned;
    const { workingCopyImageItem, openViewerFromClick } = await import('@/lib/attachmentBytes');
    await openViewerFromClick([workingCopyImageItem(fileBaseName(filePath), () => readWorkspaceFileBytes(projectId, workspaceId, filePath, false))], 0);
    return;
  }
  if (openExternalFileTab(viewModel, filePath, from, intent, opts)) return;
  await openPathWithFailureToast(filePath);
}

/**
 * 点了对话里的一张附件卡(#7193):agent 用 open_in_tab 打开过的那份文件 / 网页,重开在对话右边。
 * 与对话顶部「输出」里点那一条是同一个动作(`reopenOutput`),❌ 另写一条打开路。
 */
export function reopenSessionOutput(projectId: string, sessionId: string, output: OpenedOutput): void {
  const provisioned = asProvisioned(getSessionPageStore(projectId, sessionId));
  const viewModel = provisioned?.viewModel ?? getSessionView(projectId, sessionId);
  if (!viewModel) {
    // 卡片画在这条会话的对话里,对话挂着它的面板就在;走到这里说明对不上,如实记下。
    sessionLog.warn({ projectId, sessionId }, 'opened-output card clicked without a session view');
    return;
  }
  viewModel.reopenOutput(output);
}

/** Above this an opened image's card keeps its icon: its whole file would be read for a 136 px tile. */
const OUTPUT_THUMBNAIL_MAX_BYTES = 8 * 1024 * 1024;

/**
 * The bytes of an image the agent opened, for its card's thumbnail (`readOutputImage`): read in chunks where the working
 * copy is, as the image viewer reads it. A file outside the working copy, or larger than OUTPUT_THUMBNAIL_MAX_BYTES, has none.
 */
export async function readSessionOutputThumbnail(projectId: string, sessionId: string, rawFilePath: string): Promise<Blob | null> {
  const provisioned = asProvisioned(getSessionPageStore(projectId, sessionId));
  const workspace = provisioned && workspaceRegistry.get(projectId, provisioned.workspaceId);
  if (!provisioned || !workspace) return null;
  const namedInside = resolveEditorFilePath(workspace.path, await expandHomeTildePath(rawFilePath));
  if (namedInside === null) return null;
  const parts = await readWorkspaceBytes(projectId, provisioned.workspaceId, namedInside, OUTPUT_THUMBNAIL_MAX_BYTES);
  return new Blob(parts, { type: mimeTypeFromName(namedInside) ?? 'application/octet-stream' });
}

/**
 * 文本里的文件链接点开。`beside`:链接在对话里(聊天、编程模式的对话终端)= 开在对话右边(spec session-page「并排」);
 * 普通终端页签里的链接照旧开成页签。
 */
export function makeFileLinkHandlers(
  projectId: string,
  sessionId: string,
  opts?: { beside?: boolean; from?: null }
): { onOpenFile: (filePath: string, at?: FilePlace) => Promise<void>; onOpenExternal: (filePath: string) => void } {
  return {
    onOpenFile: async (filePath, at) => {
      // A click on a link: what fails is said with the same toast an open that fails says, not left in the console.
      await openFileInSessionEditor(projectId, sessionId, filePath, { ...opts, ...(at ? { at } : {}) }).catch((error: unknown) => {
        sessionLog.error({ err: String(error), filePath }, 'opening a linked file failed');
        notify({ title: translateSessionMessage('sessionError.openFileFailed', { path: '[path]' }), description: messageForUser(error), tier: 'error' });
      });
    },
    onOpenExternal: (filePath) => {
      void openExternalFilePath(projectId, sessionId, filePath, opts);
    },
  };
}

export function manageSessionTabsWhenReady(request: {
  projectId: string; sessionId: string; tabId?: string;
  onResult: (result: { success: boolean; tabs?: SessionPaneTab[]; closed?: boolean; error?: string }) => void;
}): () => void {
  return when(sessionPaneReady(request.projectId, request.sessionId), () => {
    const view = asProvisioned(getSessionPageStore(request.projectId, request.sessionId))?.viewModel;
    if (!view) { request.onResult({ success: false, error: 'target session pane is unavailable' }); return; }
    void (async () => {
      try {
        const result = request.tabId === undefined
          ? { tabs: sessionPaneTabs(view.paneLayout) }
          : await closeSessionPaneTab(view.paneLayout, request.tabId);
        request.onResult({ success: true, ...result });
      } catch (error) {
        request.onResult({ success: false, error: error instanceof Error ? error.message : String(error) });
      }
    })();
  }, { timeout: 10_000, onError: (error: unknown) => request.onResult({ success: false, error: String(error) }) });
}

export function openHostRequestedFileInSessionWhenReady({
  projectId,
  sessionId,
  path,
  external,
  tabKind,
  ask,
  onResult,
  timeout = 10_000,
}: {
  projectId: string;
  sessionId: string;
  path: string;
  external: boolean;
  intent: TabOpenIntent;
  tabKind?: string;
  /** Everyone who opens it, the person picks (an App's `files.openWith(file, { ask: true })`). */
  ask?: boolean;
  onResult: (result: { success: boolean; error?: string; openedWith?: string | null }) => void;
  timeout?: number;
}): () => void {
  return when(
    sessionPaneReady(projectId, sessionId),
    () => {
      const session = asProvisioned(getSessionPageStore(projectId, sessionId));
      try {
        if (!session?.viewModel) throw new Error('target session pane is unavailable');
        // Same resolver the click path uses — that is the whole point: the file does
        // not land in a different tab depending on who asked for it. An outside path
        // is a read-only external file and consults nobody, which is also where the
        // click path draws the line.
        // A picture opens in the image viewer whoever asked (owner 12-05): the person's own open (`openSessionFile`), which
        // takes it there, or to the App that claims it — ❌ a tab of its own drawn beside the conversation.
        const reportOpened = (opening: Promise<string | null | undefined>) => void opening.then(
          (openedWith) =>
            onResult(
              openedWith === undefined
                ? { success: false, error: 'The person did not pick an App to open it with' }
                : { success: true, openedWith }
            ),
          (error: unknown) => onResult({ success: false, error: error instanceof Error ? error.message : String(error) })
        );
        // 宿主替 agent(或 App)打开的:开在对话右边并排,❌ 盖住对话;用户正看着别的也 ❌ 切走(spec gugu-plugin「在工作区打开文件」)。
        if (!tabKind && opensInImageViewer(path, null)) {
          // Outside the working copy: the outside file's open, which reads it as its tab would (main checked the agent's access).
          reportOpened(external ? openExternalFilePath(projectId, sessionId, path, { beside: true }).then(() => null) : openSessionFile(projectId, sessionId, path, 'beside', undefined, ask === true));
        } else if (external) {
          // The tab a person's click opens an outside file in (`openExternalFilePath`), with the same reading rights: the
          // agent's own access to it was checked on its machine (`requireAgentFileAccess`). Never handed to a program here.
          const tab = fileTabTarget(path, true);
          session.viewModel.paneLayout.open(
            tab.kind,
            tab.args,
            { from: sessionConversationTabId(session.viewModel.paneLayout, sessionId), intent: 'beside', activate: false },
          );
          onResult({ success: true, openedWith: null });
        } else if (tabKind) {
          // 摩擦单 F122 «Open with X», named by the caller (main checked X claims it): what「用哪个打开」does once picked.
          session.viewModel.paneLayout.open(tabKind, { filePath: path }, { from: sessionConversationTabId(session.viewModel.paneLayout, sessionId), intent: 'beside', activate: false });
          onResult({ success: true, openedWith: tabKind });
        } else {
          // Reported, not predicted: the host says what actually opened because the
          // renderer is the one that opened it — after the person picked, when they had to.
          reportOpened(openResolvedFileInPane(session.viewModel, path, {
            from: sessionConversationTabId(session.viewModel.paneLayout, sessionId),
            intent: 'beside',
            activate: false,
            ...(ask ? { ask } : {}),
          }));
        }
      } catch (error) {
        onResult({
          success: false,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    },
    {
      timeout,
      onError: (error: unknown) => {
        console.error('[gugu-session] Timed out opening a host-validated file', {
          projectId,
          sessionId,
          path,
          error,
        });
        onResult({
          success: false,
          error: error instanceof Error ? error.message : String(error),
        });
      },
    },
  );
}

export function openHostRequestedBrowserInSessionWhenReady({
  projectId,
  sessionId,
  url,
  intent,
  onResult,
  timeout = 10_000,
  acquire,
}: {
  projectId: string;
  sessionId: string;
  url: string;
  intent: TabOpenIntent;
  onResult: (result: { success: boolean; error?: string; browserId?: string; created?: boolean }) => void;
  timeout?: number;
  acquire?: { browserId?: string; createIfMissing: boolean; deadline: number; mapped?: true };
}): () => void {
  const lifetime = new AbortController();
  const dispose = when(
    sessionPaneReady(projectId, sessionId),
    () => {
      const session = asProvisioned(getSessionPageStore(projectId, sessionId));
      try {
        if (!session?.viewModel) throw new Error('target session pane is unavailable');
        if (acquire) {
          void acquireBrowserPage(session.viewModel, url, acquire, lifetime.signal).then(
            (page) => onResult({ success: true, ...page }),
            (error: unknown) => onResult({ success: false, error: error instanceof Error ? error.message : String(error) }),
          );
          return;
        }
        session.viewModel.showPage(url, { intent, reload: true, beside: true, activate: false });
        onResult({ success: true });
      } catch (error) {
        onResult({
          success: false,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    },
    {
      timeout,
      onError: (error: unknown) => {
        sessionLog.error({
          projectId,
          sessionId,
          url,
          error,
        }, 'Timed out opening a host-validated browser URL');
        onResult({
          success: false,
          error: error instanceof Error ? error.message : String(error),
        });
      },
    },
  );
  return () => { lifetime.abort(); dispose(); };
}

/** Restore the tab's identity and partition, even when its React surface has left the recent-page pool. */
async function acquireBrowserPage(
  view: WorkspaceViewModel,
  url: string,
  request: { browserId?: string; createIfMissing: boolean; deadline: number; mapped?: true },
  signal: AbortSignal,
): Promise<{ browserId: string; created: boolean }> {
  const checkDeadline = () => {
    signal.throwIfAborted();
    if (Date.now() >= request.deadline) throw new Error('timed out restoring the session browser page');
  };
  const tabs = () => [...view.paneLayout.groups, ...[...view.paneLayout.windowPanes.values()].map((w) => ({ pane: w.pane }))]
    .flatMap(({ pane }) => pane.resolvedTabs.filter((tab) => tab.kind === 'browser').map((tab) => ({ pane, tab })));
  checkDeadline();
  const existing = tabs();
  let chosen = existing.find(({ tab }) => (tab.resource as BrowserTabResource).browserId === request.browserId)
    ?? existing.find(({ tab }) => tab.isFocused)
    ?? existing.find(({ tab }) => tab.isActive)
    ?? existing[0];
  const created = !chosen;
  if (!chosen && request.mapped) return prepareBackgroundBrowserPage(view, url, request, signal);
  if (!chosen) {
    if (!request.createIfMissing) throw new Error('This session has no browser tab. Use browser_navigate with a URL first.');
    view.showPage(url, { reload: false, beside: true, activate: false });
    chosen = tabs()[0];
  }
  if (!chosen) throw new Error('the session pane could not create a browser tab');
  const closeCreated = () => { if (created) chosen.pane.closeTab(chosen.tab.tabId); };
  signal.addEventListener('abort', closeCreated, { once: true });
  const timer = setTimeout(closeCreated, Math.max(0, request.deadline - Date.now()));
  try {
    const snapshot = (chosen.tab.resource as BrowserTabResource).session;
    if (!snapshot) throw new Error('the browser tab has no saved page to restore');
    const registered = await rpc.browser.registerSession({ browserId: snapshot.browserId, partition: snapshot.partition, sessionId: snapshot.sessionId });
    checkDeadline();
    if (!registered.success) throw new Error(registered.error);
    const page = await rpc.browser.ensureAgentPage({ browserId: snapshot.browserId, partition: snapshot.partition, url: snapshot.currentUrl });
    checkDeadline();
    if (!page.success) throw new Error(`could not restore the browser page: ${page.error}`);
    return { browserId: snapshot.browserId, created };
  } catch (error) {
    // Only a tab created by this failed acquisition is rolled back; existing tabs and their login stay intact.
    closeCreated();
    throw error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', closeCreated);
  }
}
