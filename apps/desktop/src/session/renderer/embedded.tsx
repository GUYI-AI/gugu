import '@/lib/engine-polyfills';
import { installLocalRendererDiagnostics } from '@/lib/localRendererDiagnostics';
import { MotionConfig } from 'framer-motion';
// gugu-embedded entry: mount the session-page <App/> into a host-provided container
// (window.__EMDASH_MOUNT__) instead of light-DOM #root, so gugu can portal it into a
// Shadow DOM at the 会话页 tab (one build / one process / CSS-isolated, NOT a webview).
// The gugu host sets window.electronAPI (stub or real RPC bridge) BEFORE loading this bundle.
// 会话页是独立文档,壳里装的垫片不跨文档:非安全上下文(http://<ip>)下 crypto.randomUUID 缺席会让这里启动即白。
import '@/lib/insecure-context-shims';
import '@/lib/billing/purchase';
installLocalRendererDiagnostics();
import { hasEntryRoot, renderEntryRoot, unmountEntryRoot } from '@/lib/renderer-entry-root';
import { chatListRestored } from '@/lib/chatSummariesBridge';
import { askLocalHost } from '@/lib/session/viewStateReading';
import { installRemoteHostSessionpageBridges } from './features/remote-hosts/install-sessionpage-bridges';
import './lib/install-sessionpage-history-bridge';
import { setupNavigationGuards } from '@renderer/app/view-registry';
import { prefetchAllAppSettings, wireNewSessionMemoryRefresh } from '@renderer/features/settings/app-settings-client';
import { tellWindowSettings } from '@renderer/features/settings/tell-window-settings';
// @@@task-fusion (#2802) — session-ui 的 CSS 栈按它自己文档的契约显式引一次。
// 从前这里是一行 `@gugu/session-ui/style.css`,那是 tsdown/vite lib 把下面这些打成的
// 产物;并入本体后包按源码消费,VE 桶(layers/tokens/surfaces/reset/sprinkles/
// 动画/SVG)与几个纯 CSS 文件各自入图 —— 内容与旧 dist/style.css 一一对应。
// session-chat-ui 不需要对应的一行:它的 src/index.tsx 头部自带 styles/global.css。
import '@gugu/session-ui/styles/global';
import '@gugu/session-ui/theme/theme.css';
import '@gugu/session-ui/theme/semantic.css';
import '@gugu/session-ui/styles/base.css';
import '@gugu/session-ui/styles/typography.css';
import '@gugu/session-ui/styles/overflow-fade.css';
import './index.css';
import '@gugu/session-shared/animation-visibility.css';
import '@gugu/session-shared/running-glyph.css';
import { isAnimationWindowVisible } from '@gugu/session-shared/animation-visibility';
import { scheduleIdle } from '@session-chat/components/engine/dom-utils';
// @@@font-single-source (#3334) — 等宽规格是 JetBrains Mono Variable(见 tokens.css 的
// --font-family-mono)。它的 @font-face 从前只由 ChatRoot 引入,于是「开过 transcript」与
// 「没开过」两种状态下,会话页其余地方的等宽字是两张脸。在入口引一次,让它恒定可用。
import '@fontsource-variable/jetbrains-mono/index.css';
// @@@terminal-cjk-cell (#5586) — 终端的等宽中文字形。它必须与 JetBrains 一样在入口引一次:
// 终端按格子排版,中文一旦回退到系统字体,宽度比就不是整数,行尾会被切掉。见 sarasa-mono.css。
import '@/styles/sarasa-mono.css';
import { watchTerminalFontReady } from '@renderer/lib/pty/terminal-font-ready';
import 'devicon/devicon.min.css';
import 'katex/dist/katex.min.css';
// sonner normally injects its CSS into document.head at runtime — invisible from inside the
// shadow root, so toasts render as a bare <ol>. Import it here so it lands in the build CSS
// that the gugu host injects INTO the shadow root (the head copy is a harmless duplicate).
import 'sonner/dist/styles.css';
import { wireInstalledAppTabs } from '@renderer/features/apps/register-app-tabs';
import { wireRemoteAppResync } from '@renderer/features/apps/wire-remote-app-resync';
import { wireMarketRefresh } from '@renderer/features/apps/wire-market-refresh';
import { wireProgramNotifications } from '@renderer/features/apps/wire-program-notifications';
import { wireAppQuit } from '@renderer/features/apps/app-dock';
import { wirePromptChanges } from '@renderer/features/library/prompts/prompt-changes';
import { wireAppHostActions } from '@renderer/features/apps/wire-app-host-actions';
import { setupAppCommandProvider } from '@renderer/lib/commands/app-commands';
import { setupInstalledAppCommandProvider } from '@renderer/features/apps/app-command-provider';
import { setupViewCommandProvider } from '@renderer/lib/commands/view-command-provider';
import { wireExternalLinkRequests } from '@renderer/lib/external-link-requests';
import { wireSessionsOnScreenReport } from '@renderer/app/sessions-on-screen';
import { focusedChat, leaveSplit, openImageWindow, openInWindow, showInWindow } from '@renderer/app/screen-layout-actions';
import { reaction } from 'mobx';
import { auxWindows } from '@renderer/app/aux-windows';
import { rpc, rpcOn } from '@renderer/lib/ipc';
import { wireModelRegistryInvalidation } from '@renderer/lib/text-model/invalidation-bridges';
import { modelRegistry } from '@renderer/lib/text-model/model-registry';
import { wireAgentReadings } from '@renderer/lib/stores/agent-replicas';
import { readWorkspace } from '@/lib/workspace/workspace';
import { onAccountChange, replicaAccount } from '@/lib/replica';
import { log } from '@renderer/utils/logger';
import type { NavigationSnapshot, SidebarSnapshot } from '@shared/view-state';
import { App } from './App';
import { migrateRenamedLocalStorageKeys } from './lib/renamed-storage-keys';
import { ErrorBoundary } from './lib/components/error-boundary';
import { UiPortalContainerProvider } from '@gugu/session-ui/react/primitives';
import { setEmbedVisible, setPortalContainer } from './lib/portal-container';
import { setEmbedView, type EmbedView } from './lib/stores/embed-view';
import { installSessionStartupFailureBridge } from './features/sessions/stores/session-startup-failures';
import { installSessionViewRequestBridge } from './features/sessions/stores/session-view-requests';
import { openSessionDetailsWhenReady } from './features/sessions/open-session-details';
import { openChatResource } from './features/sessions/open-chat-resource';
import { openChatOnScreen, returnToChatOnScreen } from './features/chats/open-chat';
import { showGroupParticipant } from './features/chats/group-participant-actions';
import { groupParticipantRequests } from './features/chats/group-participant-requests';
import { wireGroupParticipantAccount } from './features/chats/group-participant-account';
import { openSidebarPin, unpinSessionFromSidebar } from './features/sidebar/sidebar-pin-actions';
import { installSessionTabViews, prewarmSessionTabViews } from './features/sessions/session-tab-views';
import { appState } from './lib/stores/app-state';
import { disposeAcpChatResources } from './features/sessions/acp/acp-chat-resource-manager';
import { composerDrafts } from './features/sessions/composer-drafts';
import { takeSharedCallSettings } from './features/sessions/voice-call/call-settings';
import { forgetChatLayouts } from './features/chats/chat-tabs/chat-layouts';
import { expertChoices } from './features/sessions/expert-choice';
import { restoreSavedScreenSessionLocations, savedScreenSessionIds } from './features/sessions/restore-session-projects';
import { SessionLocalizationProvider } from './localization/localization-provider';
import { publishSessionPageEntry } from '@renderer/lib/lib/session-page-entry';
import { wireSharedPreviewViews } from '@/components/wire-shared-preview-views';

declare global {
  interface Window {
    __EMDASH_MOUNT__?: HTMLElement;
  }
}

const OPTIONAL_BOOTSTRAP_TIMEOUT_MS = 5_000;

async function settleOptional<T>(promise: Promise<T> | null): Promise<T | null> {
  if (!promise) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), OPTIONAL_BOOTSTRAP_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * 把本页这棵树渲染进它的 root。
 *
 * 两个调用点:`mountSessionPage` 的末尾,以及热更新重新求值时的快路径(只重渲染、不重跑一次性接线,见 `wireProcess`)。
 */
function renderSessionTree(container: HTMLElement, mountEl: HTMLElement | undefined): void {
  renderEntryRoot(
    'session-embedded',
    container,
    // 本页的浮层落在本页的挂载元素里 —— 它带着会话页的主题类(.emlight/.emdark + .gugu-skin),
    // 也跟着本页一起显示/隐藏。
    // ⚠️ 这里是 `mountEl` 而**不是** `container`:独立打开 session-embedded.html 时没有
    // `__EMDASH_MOUNT__`,container 退化成 `#root`,而 `setPortalContainer(mountEl)`
    // 在这条路径上根本没执行 —— 本页自己那套 lib/ui 浮层仍落 document.body。两边给不同的答案,
    // 就会出现「session-ui 的 popover 从 lib/ui 的 dialog 里弹出来,却在另一个层叠上下文里」。
    // 传 null ⇒ 两套机制在这条路径上都回到 Base UI 的 document.body 默认,同一棵树只有一个答案。
    <UiPortalContainerProvider value={mountEl ?? null}>
      {/* Every framer animation follows the system's reduced-motion setting (PanelTrack checks it itself). */}
      <MotionConfig reducedMotion="user">
        <SessionLocalizationProvider>
          <ErrorBoundary>
            <App />
          </ErrorBoundary>
        </SessionLocalizationProvider>
      </MotionConfig>
      {/* @@@root-stays-put: this page's popups portal into the mount element, after the tree above. With this fixed
          sibling the page is never :last-child of the mount, so opening a popup does not re-style every table cell,
          list item and paragraph on the page (same reason as the element after #root in index.html). */}
      <div data-root-sibling hidden />
    </UiPortalContainerProvider>
  );
}

/**
 * Process lifetime: wiring that is the same whichever account is signed in (bridges, visibility, the embed view,
 * invalidation and extension wiring). Runs once per evaluation of this module.
 */
function wireProcess(): void {
  wireSharedPreviewViews();
  // Install the shared document listeners before any animated surface mounts.
  isAnimationWindowVisible();
  // Portals use the mount element so they inherit the session page theme.
  const mountEl = window.__EMDASH_MOUNT__;

  // 页签的界面那半由这里登记(@@@tab-views):provider 里只留按 kind 取内容的薄壳。登记幂等,热更新再跑一遍无妨。
  // 宿主的 prewarmEmdashAssets 把这个入口预先拉下来求值;入口一起来,就趁空闲把各页签的界面也载好,第一次打开不再现等。
  installSessionTabViews();
  scheduleIdle(prewarmSessionTabViews);

  // ⚠️ 热更新会**重新执行整个入口模块** ⇒ 本函数会被跑第二遍。下面那一整段是**一次性**
  // 接线(可见性桥、缓存失效桥、扩展注册),跑第二遍会挂重复监听。已经有 root 就说明这一遍是热更新,只重渲染。
  // 入口脚本是 `<script type="module">`(defer),模块执行时文档已解析完 ⇒ 这里取 `#root` 安全。
  const container = mountEl ?? (document.getElementById('root') as HTMLElement);
  // #4602: 会话启动失败账本的读端交给宿主 —— 对话页那棵树据此在当前 DM 里把 hydrate 失败显形。
  // 同一种边界(window 全局适配对象),方向是本页 → 宿主;见 session-startup-failures.ts 抬头。
  // ⚠️ 必须在下面那个热更新早返回**之前**:热更新会重新求值整条 import 链,账本是新的一份 module 实例,
  //    桥要跟着指向新的那份,否则宿主读的是旧实例里那张永远空着的 Map。装桥本身幂等,每次求值都装无妨。
  installSessionStartupFailureBridge(window);
  wireGroupParticipantAccount();
  // gugu-dev#181 壳要打开一条对话:对话是这屏的一块(session-view-requests.ts)。同上,热更新前装。
  installSessionViewRequestBridge(window, {
    openChat: openChatOnScreen,
    returnToChat: returnToChatOnScreen,
    focusedChat,
    openChatResource,
    openDetails: openSessionDetailsWhenReady,
    openChatInWindow: (chatId, fromWindowId) => openInWindow({ kind: 'chat', chatId }, undefined, fromWindowId),
    openChatWithinWindow: (windowId, chatId) => showInWindow(windowId, { kind: 'chat', chatId }),
    windowChatId: (windowId) => {
      const content = auxWindows.windows.get(windowId)?.content;
      return content?.kind === 'chat' ? content.chatId : null;
    },
    subscribeWindowContent: (windowId, listener) => reaction(() => auxWindows.windows.get(windowId)?.content, listener),
    openImageWindow,
    openGroupChat: (sourceChatId, chatId) => showGroupParticipant(sourceChatId, { kind: 'chat', chatId }),
    prepareGroupSession: (sourceChatId, target) => groupParticipantRequests.prepare(sourceChatId, target),
    unpinFromSidebar: unpinSessionFromSidebar,
    openSidebarPin,
    leaveSplit,
  });
  installRemoteHostSessionpageBridges(window, () => appState.navigation.navigate('new-session'));
  if (hasEntryRoot(container)) {
    renderSessionTree(container, mountEl);
    hmrReevaluated = true;
    return;
  }
  // @@@task-fusion (#2802) — 拆掉 shadow root 后浮层不再需要重定向:document.body 就在同一棵
  // 文档树里,会话页的主题类由挂载元素(.emlight/.emdark + .gugu-skin)向下继承,portal 到
  // body 的浮层则由 host 在 body 上同步同一组类来解析主题变量。
  // ⚠️ 下面这段可见性接线**必须留在 shadow 判断之外**:它从前写在 `if (mountRoot instanceof
  // ShadowRoot)` 里面,没有 shadow 就永远不会执行 —— host 切走「任务」tab 时收不起来,
  // 文档级快捷键会一直挂着。这是拆 shadow 最容易漏掉的一处连带影响。
  const w = window as unknown as {
    __EMDASH_SET_VISIBLE__?: (v: boolean) => void;
    __EMDASH_EMBED_VISIBLE__?: boolean;
  };
  w.__EMDASH_SET_VISIBLE__ = setEmbedVisible;
  if (w.__EMDASH_EMBED_VISIBLE__ === false) setEmbedVisible(false);
  if (mountEl) {
    // 浮层容器 = 挂载元素本身:Base UI 的 portal 落在它下面即可继承主题类,不必再造一层。
    // @@@4321 这里从前还往 `window.__EMDASH_PORTAL_CONTAINER__` 写一份给 @gugu/session-ui 读。
    // 那是个**文档级**全局,而咕咕主渲染层与本页是同一文档里的两棵 React 树、共用同一份
    // session-ui —— 于是主渲染层(创建向导等)的弹层也被吸进本页这个「常驻挂载、平时隐藏」的
    // overlay,打开了却不可见也点不到。改由 React context 按树声明(下方 UiPortalContainerProvider),
    // 谁在本页的树里,谁才 portal 到本页的浮层。
    setPortalContainer(mountEl);
  }

  // The ONE persistent embed instance can render either the full session-page Workspace
  // or the session-create root — see lib/stores/embed-view.ts for why this is a
  // reactive switch on a single instance rather than a second independent module load. The host
  // (gugu MainLayout) flips this via __EMDASH_SET_EMBED_VIEW__ whenever it needs the embed to show
  // a different root; App.tsx reads the store reactively. __EMDASH_EMBED_VIEW__ only seeds the
  // initial value for a host that set it before this bundle finished loading.
  const embedViewWindow = window as unknown as {
    __EMDASH_SET_EMBED_VIEW__?: (v: EmbedView) => void;
    __EMDASH_EMBED_VIEW__?: EmbedView;
  };
  embedViewWindow.__EMDASH_SET_EMBED_VIEW__ = setEmbedView;
  if (embedViewWindow.__EMDASH_EMBED_VIEW__) {
    setEmbedView(embedViewWindow.__EMDASH_EMBED_VIEW__);
  }

  // 改名前写下的本地存储键(`emdash:*`)搬到新名字下 —— 要在任何读它们的界面渲染之前。
  try {
    migrateRenamedLocalStorageKeys(localStorage);
  } catch {
    /* storage blocked */
  }

  wireModelRegistryInvalidation(modelRegistry);
  wireAgentReadings();
  wireNewSessionMemoryRefresh();
  tellWindowSettings();
  wireExternalLinkRequests();
  // 屏上的会话报给主进程:闲置回收不停人正看着的会话(spec idle-reclaim「不在屏上」)。
  wireSessionsOnScreenReport();
  // Extensions register their tab providers off the critical path (#2374): a tab whose provider
  // has not arrived yet is held as a placeholder and promoted in place once it registers, so the
  // session page never waits on an inventory read to become usable. The providers follow the
  // installedExtensions('local') replica from here on; this reads it once (the snapshot kept only the dock).
  wireInstalledAppTabs();
  // 有新版 / 被撤回 / 已弃用的提示在启动时查一次(#5410 spec:❌ 轮询、❌ 横幅),之后跟着市场目录变;自动更新做了什么进铃铛 ——
  // 同样脱离关键路径;读失败落在 marketUpdates('local') 的读数上(App 页不写版本),不吞成「没有更新」。
  wireMarketRefresh();
  wireProgramNotifications();
  wireRemoteAppResync();
  // 左栏「开着」的小点:哪些 App 退出了、还没再打开,由主进程推过来(#7050)。
  wireAppQuit();
  // 某个 App 的程序改了提示词(Prompt 管理):重读一遍,删的那条当场给撤销。
  wirePromptChanges();
  // Synchronous on purpose: main refuses to deliver an extension's action until
  // this side has declared itself ready, so an extension that acts the instant
  // its surface loads must not race the restore's awaits.
  wireAppHostActions();
}

/**
 * Account lifetime: the signed-in account's view (navigation, screen, sidebar, its stored conversations), then the tree.
 * The host mounts the page when an account's product mounts and unmounts it when that product goes (sign-out, a
 * lost session): the next account gets a fresh tree and a fresh restore, never the previous account's.
 */
async function mountSessionPage(): Promise<void> {
  shownAccount = replicaAccount().id;
  composerDrafts.returnTo(shownAccount);
  if (shownAccount) takeSharedCallSettings(shownAccount);
  const mountEl = window.__EMDASH_MOUNT__;
  const container = mountEl ?? (document.getElementById('root') as HTMLElement);
  // Settings restoration is additive. Do not hold the only React mount behind a non-critical RPC: a first-run
  // settings read or a project mount failure must leave the task surface usable and visible rather than an
  // endless host skeleton.
  // Project loading is store-owned and may continue after the first render; it must never hold
  // the only React mount behind a slow database or filesystem call.
  void appState.projects.load().catch((error: unknown) => {
    log.warn('Project bootstrap failed:', error);
  });

  // Main checks the workspace's saved view against its sessions (an archived one is not reopened); the rest of the
  // workspace is in memory (ViewStateGate). No time limit, a dropped link asks again and a refusal fails the mount:
  // mounted without the answer, the page would write the default view over the saved one.
  const navigationRead = askLocalHost(() => rpc.viewState.restoreNavigation(readWorkspace('shell', 'navigation') ?? null) as Promise<NavigationSnapshot | null>);
  const results = await Promise.allSettled([
    navigationRead,
    askLocalHost(() => rpcOn(null).viewState.getForRestore(savedScreenSessionIds())),
    settleOptional(prefetchAllAppSettings()),
    // The account's stored conversations (local rows, never the network): the list, the inner head and the open
    // conversation are in the first frame instead of arriving after it.
    chatListRestored(),
  ]);
  const savedNav = await navigationRead;
  const [, restoreResult] = results;
  for (const result of results) {
    if (result.status === 'rejected') log.warn('Renderer bootstrap optional state failed:', result.reason);
  }
  const sidebarResult = readWorkspace('shell', 'sidebar');
  const restoreState = restoreResult.status === 'fulfilled' ? restoreResult.value : null;
  restoreSavedScreenSessionLocations(restoreState?.locations ?? []);

  if (!commandsReady) {
    setupNavigationGuards();
    setupAppCommandProvider();
    setupInstalledAppCommandProvider();
    setupViewCommandProvider();
    commandsReady = true;
  }
  if (savedNav) appState.navigation.restoreSnapshot(savedNav);
  if (sidebarResult) {
    appState.sidebar.restoreSnapshot(sidebarResult as Partial<SidebarSnapshot>);
  }
  appState.keepShell();

  renderSessionTree(container, mountEl);
}

// @@@terminal-cjk-cell (#5586) — 不 await:终端字体只影响「格子量得准不准」,不该挡在首帧前面。
// 它落地后自己广播一次重测,见 terminal-font-ready.ts。
watchTerminalFontReady();

/**
 * The account's product went away: drop its tree, and what its stores hold (they are module singletons and would outlive
 * the tree). The next `mountSessionPage` starts from a fresh root and reads that account's own.
 */
function unmountSessionPage(): void {
  const container = window.__EMDASH_MOUNT__ ?? document.getElementById('root');
  if (container) unmountEntryRoot(container);
  forgetChatLayouts();
  auxWindows.forgetAccount();
  appState.forgetAccount();
  disposeAcpChatResources();
  composerDrafts.leaveAccount(shownAccount);
  expertChoices.clear();
}

let commandsReady = false;
/** Whose page is mounted, or was last; null once it signed out. */
let shownAccount: string | null = null;
let hmrReevaluated = false;
wireProcess();
onAccountChange((id) => {
  if (id !== null || shownAccount === null) return;
  composerDrafts.forgetAccount(shownAccount);
  shownAccount = null;
});
publishSessionPageEntry({ mountSessionPage, unmountSessionPage });
// Opened on its own (session-embedded.html, no host): there is no account lifetime around it, so it mounts at once.
if (!window.__EMDASH_MOUNT__ && !hmrReevaluated) {
  mountSessionPage().catch((error: unknown) => {
    log.error('Renderer bootstrap (embedded) failed:', error);
  });
}
