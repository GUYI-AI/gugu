// 会话页(源码在 apps/desktop/src/session 与 packages/session-*)。它与咕咕**同一次 rollup**出产物(第二个入口 session-embedded.html),
// 这里把产出的 bundle 直接挂进咕咕自己的文档(light DOM,不是 Shadow DOM,见下方 @@@task-fusion)——
// 同一文档、同一进程、同一 React 版本;会话页的样式在构建时收窄到 .gugu-skin 下,靠它与咕咕隔开。
//
// 「原生融入」皮肤(owner 令:会话页要看起来本来就长在 gugu 里、UI 风格一致):
// 会话页的主题靠在挂载元素上打 emlight/emdark 类切换其 --neutral-*/--jade-* 原始色阶,
// 上层语义 token(--background/--foreground/--border 及 --em-* 设计系统)从中派生。我们
// 给挂载元素同时打 gugu-skin 标记 + 跟随 gugu 主题的 emlight/emdark,再在会话页自身
// CSS 之后注入一段桥接 <style>:把会话页的原始色阶/语义原色重定义为 gugu 的语义 token
// (--bg/--fg/--primary/--border-color… 从咕咕的 :root 继承下来)。桥接规则不进 @layer、且
// 注入在后 → 稳压会话页的分层/在前规则。gugu 切明暗 → 挂载类翻转 → 会话页整体跟随。
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { loadFor, loadOnce } from '@/lib/loadOnce'
import { createSelectStore, useSelect } from '@/lib/selectStore'
import { useTranslation } from 'react-i18next'
import { platform } from '@/platform'
import { i18n } from '@/i18n'
import { useTheme, type Theme } from '@/store/theme'
import { sessionSkinClassName } from './sessionSkin'
import { AlertCircle, RefreshCw } from '@/lib/icons'
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator'
import { hasStartupMotion, retainStartupMotion, subscribeStartupMotion } from '@/lib/startup-motion'
import {
  createSessionHostWsClient,
  resolveSessionHostEndpoint,
  type SessionHostConnectionState,
  type SessionHostWsClient,
} from '@/lib/session-host-ws-client'
import { installSessionShellAuthHandoff } from '@/lib/session-shell-auth-handoff'
import { createWebSessionShellAnswers } from '@/lib/session-shell-web-answers'
import { answerSessionShellChannels, createSessionShellPort } from '@/session/shared/lib/ipc/shell-port'
import { findSessionHostBridge, SESSION_HOST_BRIDGE_KEY } from '@/session/renderer/lib/electron-api'
import { createAccountProcessHostBridge } from '@/lib/session/account-process-host-bridge'
import { accountProcessHome } from '@/lib/devices/accountProcessHome'
import { openMachineSessionHostPipe } from '@/lib/remoteSessionHost'
import { importSessionEntry } from './importSessionEntry'
import { sessionPageEntry, type SessionPageEntry } from '@renderer/lib/lib/session-page-entry'
import {
  parseEmdashManifest,
  requireEmdashManifestAssets,
  type EmdashManifestTransport,
} from './emdash-manifest'
import './EmdashSessionFrame.css'

// @@@single-rollup (#2802 片1) — 会话页入口现在与咕咕**同一次 rollup**产出,清单就是 dist 里与
// index.html 并排的 `emdash-embedded.html`,资产也在同一个 assets/ 下。此前它来自管线外的独立构建
// (`public/emdash/` → `dist/emdash/`),那条路径让开发机上「源码新、会话页 UI 旧」成为常态且静默
// (#2798);同生同灭之后这类漂移在结构上不再可能。
//
// **必须相对 document 解析**:绝对量 '/emdash-embedded.html' 在 file:// 下会打到文件系统根
// → fetch 失败、会话页整片白屏(#2220 打包/真机启动才暴露,dev 的 http origin 掩盖了它)。
// 用 document.baseURI 解析既覆盖 dev 的 http,也覆盖打包后的 file://。
const EMDASH_BASE_URL = new URL('.', document.baseURI)
const EMDASH_MANIFEST_URL = new URL('session-embedded.html', EMDASH_BASE_URL)

const sheets = new Map<string, Promise<void>>()

/**
 * 会话页的一张构建 CSS,以 `<link rel="stylesheet">` 挂进 document.head(@@@entry-css-as-link)。
 * ❌ 别回到「取下文本、注成 <style>」:vite 的预载助手判断一张 CSS 是否已在，只认 `link[href]`。注成 <style> 时它认不出，
 * 只要某个动态 import 的依赖清单里出现了入口那张表(比如某个大编辑器包静态引了入口 chunk),它就再插一个 link ——
 * 477 KB 重新下载、重新解析、字体重新取(mac1 实测：第一次打开 diff 因此慢 40–50 ms)。用 link 挂，相对 url() 也按表自己的位置解析，
 * 不必再改写。
 * 两个入口共用的 chunk(vendor、mermaid…)index.html 已经挂过：再挂一个 link，同一份规则就进文档两次，
 * 还被挪到宿主自己的表之后，改了层叠序。已经挂着的那张直接用。
 */
function attachStylesheet(href: string, index: number, urls: string[]): Promise<void> {
  return loadFor(sheets, href, () => new Promise<void>((resolve, reject) => {
    // index.html 的样式表会阻塞渲染：脚本跑到这里时它们早已加载完。
    const links = [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')]
    if (links.some((link) => link.href === href)) return resolve()
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.href = href
    link.setAttribute('data-sessionpage-css', '')
    link.onload = () => resolve()
    link.onerror = () => {
      link.remove()
      reject(new Error(`embedded stylesheet failed to load: ${href}`))
    }
    // A retry must precede its surviving siblings, even while they are still loading.
    const next = links.find((node) => node.parentNode === document.head && urls.indexOf(node.href) > index && node.hasAttribute('data-sessionpage-css'))
    document.head.insertBefore(link, next ?? null)
  }))
}

const readManifest = loadOnce(async () => {
  const response = await fetch(EMDASH_MANIFEST_URL.href)
  if (!response.ok && response.status !== 0) {
    throw new Error(`embedded manifest request failed (${response.status})`)
  }
  const transport: EmdashManifestTransport = import.meta.env.DEV ? 'vite-dev' : 'built'
  const refs = requireEmdashManifestAssets(parseEmdashManifest(await response.text()), transport)
  const jsUrl = resolveEmdashAsset(refs.script)

  // Start download/parse of the renderer before the user reaches the task surface.
  if (!document.head.querySelector('link[data-emdash-module-preload]')) {
    const preload = document.createElement('link')
    preload.rel = 'modulepreload'
    preload.href = jsUrl
    preload.setAttribute('data-emdash-module-preload', '')
    document.head.appendChild(preload)
  }

  // Vite dev serves source HTML: CSS imports belong to the module graph and intentionally do not
  // appear as stylesheet links. Built HTML externalizes CSS, so the host attaches every listed sheet.
  return { jsUrl, stylesheets: transport === 'vite-dev' ? null : refs.stylesheets.map(resolveEmdashAsset) }
})

const getEmdashAssets = loadOnce(async () => {
  const { jsUrl, stylesheets } = await readManifest()
  // ⚠️ 全部 stylesheet,不是第一张 —— 张数由 vite 的 chunk 切分决定(见 emdash-manifest.ts)。
  // 挂的顺序 = 文档序 = 构建产出的层叠序,❌ 不能重排(后表覆盖前表)。预热时就挂上：会话页规则收窄在 .gugu-skin 下，早挂不伤咕咕。
  if (stylesheets) await Promise.all(stylesheets.map(attachStylesheet))
  return { jsUrl, built: stylesheets !== null }
})

// One mount element for the process: the entry's process-wide wiring (popup layer, visibility) is bound to it.
let sessionMount: HTMLDivElement | null = null
function sessionMountElement(): HTMLDivElement {
  if (!sessionMount) {
    sessionMount = document.createElement('div')
    sessionMount.style.cssText = 'height:100%;width:100%'
  }
  const host = window as unknown as { __EMDASH_MOUNT__?: HTMLElement }
  host.__EMDASH_MOUNT__ = sessionMount
  return sessionMount
}

const loadSessionEntry = loadOnce(async (jsUrl: string, built: boolean): Promise<SessionPageEntry> => {
  // 构建 CSS 全部到了再挂内容(不闪无样式的一帧);皮肤桥紧跟在它们后面，赢得层叠。Vite dev 下样式随 module 求值注入,
  // 皮肤桥要排在它们之后,所以等 import 兑现再挂。
  // import() 兑现 = 整张模块图求值完了(等宏任务的顶层 await 也算在内);取文件失败、解析错、求值时抛错、顶层 await
  // 被拒都让它被拒，拒绝原因就是那个真实的错误。
  if (built) appendSkinBridge()
  await importSessionEntry(jsUrl)
  if (!built) appendSkinBridge()
  return sessionPageEntry()
})

function appendSkinBridge(): void {
  if (document.head.querySelector('style[data-gugu-skin]')) return
  const bridge = document.createElement('style')
  bridge.setAttribute('data-gugu-skin', '')
  bridge.textContent = GUGU_SKIN_BRIDGE_CSS
  document.head.appendChild(bridge)
}

let sessionPageQueue: Promise<unknown> = Promise.resolve()
function queueSessionPage(step: () => Promise<unknown>): void {
  sessionPageQueue = sessionPageQueue.then(step)
}

// MainLayout calls this only for the desktop shell. Keeping the warm-up out of module scope is
// important: mobile/Web imports still share the component graph, but must not fetch/parse the 14MB
// desktop task renderer just because the module was bundled.
// eslint-disable-next-line react-refresh/only-export-components -- the layout needs this explicit desktop-only prewarm hook.
export function prewarmEmdashAssets(): void {
  // 网页版:桥必须先于会话页任何模块装上(预热会把 bundle 拉进来求值)。桌面版此调用是空操作。
  installSessionHostBridge()
  void getEmdashAssets().catch(() => undefined)
}

// 会话页的中性色在 session/renderer/index.css 里就接着 gugu token,这里只留挂载元素自己的几条皮肤规则。
const GUGU_SKIN_BRIDGE_CSS = `
.gugu-skin {
  color-scheme: light dark;
}

/* @@@shadow-lift (Refs #6104) — 浮层只有一档投影。这几条从前分别指向 --shadow-popover 与
   --shadow-modal(当时是两个不同的值),现在两个名字本来就都是 --shadow-lift 的别名,
   这里直接写那一档,少一跳。
   为什么用 data-slot 做选择器:popup 的投影写在 vanilla-extract 组件样式里,类名带 hash,
   而 data-slot 是组件渲染时真实打在 DOM 上的属性,稳定。 */
.gugu-skin [data-slot='popover-content'],
.gugu-skin [data-slot='combobox-content'],
.gugu-skin [data-slot='dropdown-menu-content'],
.gugu-skin [data-slot='dropdown-menu-sub-content'],
.gugu-skin [data-slot='dialog-content'] {
  box-shadow: var(--shadow-lift);
}
.gugu-skin [data-slot='combobox-content'] { --em-surface-input: var(--input-bg); }

/* 兜底 + 实测必要(非仅"以防万一"):会话页用 Tailwind v4 preflight 的
   'html, :host { font-family: var(--default-font-family, ui-sans-serif…) }' 做基础字体
   ——它设在根上、走继承落到 mount 的每个后代,我们从没碰过
   --default-font-family 这个变量。绝大多数组件(如 Home 的 ActionListItem)也没有任何
   font-* 工具类去引用 --em-font-sans/--em-type-*,所以只改那些变量文字并不会真的变
   Sora——实测验证:同一条规则不带 !important 时 computed font-family 仍是 preflight 的
   default 栈,加 !important 才真正切到 Sora(回归探针见
   e2e/agent/taskpage-emdash-skin-shots.spec.ts(#6270 已删) 的 "Home ... label font-family" 诊断)。
   :where() 保零特异度,!important 只用来稳赢 preflight。
   .gg-md 的后代排除:共享 markdown 排版自己定字体(正文继承这里的 Sora、代码行 mono、公式 KaTeX),
   被钉成 Sora 的是代码里的着色 span 和整棵 KaTeX 子树。 */
.gugu-skin :where(:not(code):not(pre):not(kbd):not(samp):not([class*='mono']):not(.cm-editor):not(.cm-editor *):not(.xterm):not(.xterm *):not([class*='devicon']):not([class*='codicon']):not([data-chat-root], [data-chat-root] *, [data-chat-overlay], [data-chat-overlay] *):not(.gg-md *)) {
  font-family: var(--em-font-sans) !important;
}
/* 图标字体排除(找茬 #8):会话页带 devicon(woff/ttf,element 级 font-family:'devicon')做技术/语言
   图标——若被上面 !important 钉成 Sora 会渲成豆腐块。排除 devicon/codicon 类,让会话页自带的图标
   字体声明生效。icon = SVG(lucide 等)不受 font-family 影响。 */

/* 光排除还不够:排除只挡住"直接命中 mono 元素/子树"的那一条规则,但 Sora 仍会从
   编辑器/XTERM 容器的祖先(被上面那条规则改成 Sora)顺着继承流进 .xterm/.cm-editor
   内部没有自己 font-family 声明的节点(实测验证:.xterm 根节点原本无显式声明,靠继承,
   排除后仍读到 Sora)。故这里对 mono 区域做一条正向兜底,显式钉回 --em-font-mono——
   真选择器(非 :where())给够特异度,不依赖 !important 同权重下的源序仲裁。 */
.gugu-skin code,
.gugu-skin pre,
.gugu-skin kbd,
.gugu-skin samp,
.gugu-skin [class*='mono'],
.gugu-skin .cm-editor,
.gugu-skin .cm-editor *,
.gugu-skin .xterm {
  font-family: var(--em-font-mono) !important;
}
/* @@@terminal-cjk-cell (#5586) — ⚠️ 这里**只钉 .xterm 根节点**,❌ 不带 .xterm 的子树。
   (注意:这段 CSS 活在一个模板字符串里,注释里 ❌ 不能出现反引号 —— 会把字符串提前截断,
   整个任务页白屏。2026-09-14 踩过一次。)
   带上子树会连 .xterm-rows 一起钉死,而 xterm 自己给那一层注入的 font-family 正是它
   **量格子时用的那一支**;被 !important 压掉之后,「量」和「画」就成了两套字体 ——
   量的是 options.fontFamily,画的是 --em-font-mono。owner 2026-09-13 圈的「消息列表遮罩」
   就是这么来的,而且它还让设置里的自定义终端字体**根本不生效**(改了只改量、没改画)。
   根节点这一条仍要留着:它挡的是 Sora 从祖先继承进终端(见上一条规则的说明)。 */

/* 任务页左栏背景 → gugu 的 --sidebar(比会话页默认的 background-tertiary 更贴 gugu 的
   深浅层次)。bg-background-tertiary 是 Tailwind 字面量工具类(非 hash 类名),且只有
   LeftSidebar 的根节点在用(已核实全仓唯一命中,含 /80 透明度变体走独立类名不受影响)。 */
.gugu-skin .bg-background-tertiary {
  background-color: var(--sidebar);
}

/* Home 入口的「卡片式」行(ActionListItem:rounded-lg + bg-background + p-4)以及仓库里
   同款「卡片行」惯用法(设置页各行、GitHub 连接卡等同一 rounded-lg+bg-background 组合)
   统一放大到 gugu 的卡片圆角 + 1px 描边,读出「卡片」而不是「按钮」的质感。 */
.gugu-skin .rounded-lg.bg-background {
  border-radius: var(--radius-xl);
  border: 1px solid var(--border-color);
}
.gugu-skin .rounded-lg.bg-background:hover {
  background-color: var(--hover);
}
`

// @@@task-web-host — 会话页宿主桥的安装。桌面版:preload 已把 electronAPI 注入 window,什么都不做;
// 网页版:造一个 WebSocket 客户端连无头宿主,挂到 window.__GUGU_TASK_HOST_BRIDGE__(❌ 不挂到
// electronAPI 那个名下:壳里多处拿它的真值判「是不是 Electron」)。必须在加载会话页 bundle 之前装好
// —— bundle 的 ipc.ts 在模块求值时就取桥。
let sessionHostClient: SessionHostWsClient | null = null
/** ④ The web shell's task-host connection (state, endpoint), published by `installSessionHostBridge`. Owner: this window. */
const hostConnection = createSelectStore<{ state: SessionHostConnectionState; endpoint: string } | null>(null)
let accountProcessBridgeInstalled = false
function installSessionHostBridge(): SessionHostWsClient | null {
  if (platform.kind === 'electron') {
    installAccountProcessBridge()
    return null
  }
  if (!sessionHostClient) {
    sessionHostClient = createSessionHostWsClient(resolveSessionHostEndpoint(), {
      messages: () => ({
        hostNotConnected: i18n.t('shell.taskFrame.hostNotConnected', { ns: 'main' }),
        hostConnectionLost: i18n.t('shell.taskFrame.hostConnectionLost', { ns: 'main' }),
        hostUnreachable: i18n.t('shell.taskFrame.hostUnreachable', { ns: 'main' }),
      }),
    })
    // 壳通道(sessionpage:*)由本页面当场应答,其余交给宿主(#5012)。账号侧的活壳委托给宿主的 sessionpageIdentity.*,
    // 为此先把登录态交给宿主(装桥时 / 登录态变化 / 宿主重连各推一次)。
    const hostApi = sessionHostClient.api
    const hostInvoke = (channel: string, ...args: unknown[]) => hostApi.invoke(channel, ...args)
    ;(window as unknown as Record<string, unknown>)[SESSION_HOST_BRIDGE_KEY] = {
      ...hostApi,
      connection: { state: sessionHostClient.state, onStateChange: sessionHostClient.onStateChange },
      invoke: answerSessionShellChannels(hostInvoke, createWebSessionShellAnswers(hostInvoke)),
    }
    const client = sessionHostClient
    const publishConnection = () => hostConnection.set({ state: client.state(), endpoint: client.endpoint.url })
    publishConnection()
    client.onStateChange(publishConnection)
    installSessionShellAuthHandoff({
      hostInvoke,
      onHostOpen: (cb) => client.onStateChange((state) => { if (state === 'open') cb() }),
    })
    void sessionHostClient.connect().catch(() => undefined)
  }
  return sessionHostClient
}

// @@@account-process-bridge — 桌面版、账号在自己的进程里(GUGU_ACCOUNT_PROCESS_MODE=1):会话页的宿主是登录着的账号的
// 进程,经本机 link 连(account-process-host-bridge.ts);窗口自己的那几条(窗口、内置浏览器、App、预览、壳口)仍走 preload。
function installAccountProcessBridge(): void {
  const electron = window.electronAPI
  if (accountProcessBridgeInstalled || !electron?.accountProcessMode) return
  accountProcessBridgeInstalled = true
  const { bridge, client } = createAccountProcessHostBridge({
    window: electron,
    home: accountProcessHome,
    openPipe: openMachineSessionHostPipe,
    messages: () => ({
      hostNotConnected: i18n.t('shell.taskFrame.hostNotConnected', { ns: 'main' }),
      hostConnectionLost: i18n.t('shell.taskFrame.hostConnectionLost', { ns: 'main' }),
      hostUnreachable: i18n.t('shell.taskFrame.hostUnreachable', { ns: 'main' }),
    }),
    deliverPortToPage: (channel, port) => window.postMessage({ kind: channel }, '*', [port]),
  })
  ;(window as unknown as Record<string, unknown>)[SESSION_HOST_BRIDGE_KEY] = bridge
  void client.connect().catch(() => undefined)
}

function resolveEmdashAsset(ref: string): string {
  // embedded.html refs are like "./assets/embedded-xxxx.js" — resolve against the session-page base dir.
  // 返回完整 href（含 origin/scheme）→ http 与 file:// 两种加载方式都对（❌ 不能只返回 pathname，file:// 下会丢盘符路径）。
  return new URL(ref, EMDASH_BASE_URL).href
}


// @@@fail-loud(owner 拍板):会话页起不来(资产没有正确载入 / renderer bootstrap 失败)= 应用级顶级错误,
// 经 main 直接退出整个 App(错误框 + exit 1),❌ 半残运行。invoke 通道意外缺失时错误卡兜底显示(仍 fail loud)。
function reportFatalBootFailure(err: unknown): void {
  console.error('[sessionpage] 会话页挂载失败', err)
  // 桌面版:经壳口到 main 退出整个 App;网页版:壳就是本页面,应答为空操作,错误卡照常显示。
  const bridge = findSessionHostBridge()
  if (!bridge) return
  void createSessionShellPort((channel, ...args) => bridge.invoke(channel, ...args))
    .fatalBoot(err instanceof Error ? (err.stack ?? err.message) : String(err))
    .catch(() => undefined)
}

export function EmdashSessionFrame() {
  const { t } = useTranslation('main')
  const hostRef = useRef<HTMLDivElement>(null)
  const mountRef = useRef<HTMLDivElement | null>(null)
  // 会话页首次冷加载期间显示加载动画，内容挂上后收起。错误卡留给资源或 renderer 启动失败。
  // The owner removed the wall-clock fallback: cold loading may take several seconds or more, and the app normally prewarms this page. A slow boot alone is not an error.
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading')
  // 网页版:无头宿主的连接状态;桌面版恒为 null(桥在 preload 里,没有"连接"这回事)。
  const connection = useSelect(hostConnection, (value) => value, Object.is)
  const disconnected = connection?.state === 'closed'
  const hostEndpoint = connection?.endpoint
  // Cold start keeps one loader (spec loading-state, #2571): while the startup wordmark is up and this frame is the page on
  // screen, it holds the wordmark until the task page has drawn or cannot (error card, web host not connected), instead of
  // a second loader after it. Warming up behind another page it lets go at once; a later load shows the ordinary loader.
  const rootRef = useRef<HTMLDivElement>(null)
  const startupShown = useSyncExternalStore(subscribeStartupMotion, hasStartupMotion, () => false)
  const [startedBehind, setStartedBehind] = useState(false)
  const holdsStartup = startupShown && loadState === 'loading' && !disconnected && !startedBehind
  // Held in the commit that mounts it: the wordmark leaves right after the first commit unless something holds it.
  useLayoutEffect(() => holdsStartup ? retainStartupMotion() : undefined, [holdsStartup])
  // MainLayout places the frame over its slot in its own layout effect, after this one; a hidden slot leaves it 0 × 0.
  useEffect(() => {
    const box = rootRef.current?.getBoundingClientRect()
    if (!box || box.width === 0 || box.height === 0) setStartedBehind(true)
  }, [])
  const { theme } = useTheme()
  // 挂载是异步创建的(fetch embedded.html 之后),用 ref 让创建时能读到最新主题。
  const themeRef = useRef<Theme>(theme)
  themeRef.current = theme

  // gugu 主题翻转 → 同步会话页挂载元素的 emlight/emdark(保留 gugu-skin 标记)。
  useEffect(() => {
    const mount = mountRef.current
    if (mount) mount.className = sessionSkinClassName(theme)
  }, [theme])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    installSessionHostBridge()
    // @@@task-fusion (#2802) — 这里从前是 `host.attachShadow({ mode: 'open' })`。
    // shadow root 当初的职责是隔离**两个各自独立的样式系统**;现在只剩一份构建、
    // 一套 token、一道 lint,那个前提消失了,而边界本身开始持续产 bug:浏览器把 CSS 送进
    // document 的每一条正常路径都会在这条边界上失效,于是每遇到一次就打一个补丁 ——
    // 浮层要重定向出 document.body、sonner 的 CSS 要手动再引一次、要挂全局变量让下拉框
    // portal 进来、@font-face 还必须往 head 复制一份(Chromium 不认 shadow 内的 @font-face)、
    // 懒加载 chunk 的样式则整个掉在 head 里进不来(owner 报的「chat UI 只剩文字」即此)。
    // 六个补丁同一个病根。现在改为直接挂进 light DOM:样式投递回到浏览器的默认语义,
    // 隔离改由「会话页自己的全局规则收窄到 .gugu-skin」承担(见 session/renderer/index.css 的说明)。
    const mount = sessionMountElement()
    // gugu-skin 皮肤 + 跟随 gugu 当前主题的会话页主题类。
    mount.className = sessionSkinClassName(themeRef.current)
    mountRef.current = mount

    // 会话页 React 真挂上内容(mount 出现子节点)→ 收起 loading 态。慢不算失败:等多久都只是加载态。
    const mountWatch = new MutationObserver(() => {
      if (!mount.childElementCount) return
      setLoadState('ready')
      mountWatch.disconnect()
    })
    mountWatch.observe(mount, { childList: true })
    // 会话页起不来 —— 资源没取到、入口 module 载不进来或求值时出错(import 被拒)、这个账号的那棵树挂不上(mountSessionPage 被拒)
    // —— 都走这一个处理:错误卡 + fail loud,❌ 半残运行(product spec「打开速度」)。
    let live = true
    const failBoot = (err: unknown) => {
      if (!live) return
      mountWatch.disconnect()
      setLoadState('error')
      reportFatalBootFailure(err)
    }

    // The page lives as long as this frame, which lives as long as the signed-in account's product: mounted here,
    // unmounted when the frame goes (sign-out, a lost session). Mount and unmount run one after another, so a frame
    // that goes while its account is still restoring leaves no tree behind (and StrictMode's setup → cleanup → setup
    // ends mounted).
    const entry = getEmdashAssets().then(({ built, jsUrl }) => {
      host.appendChild(mount)
      return loadSessionEntry(jsUrl, built)
    })
    queueSessionPage(() => entry.then((page) => live ? page.mountSessionPage() : undefined).catch(failBoot))
    return () => {
      live = false
      mountWatch.disconnect()
      queueSessionPage(() => entry.then((page) => page.unmountSessionPage(), () => undefined))
    }
  }, [])

  return (
    <div ref={rootRef} className="gg-session-frame">
      <div ref={hostRef} className="gg-session-frame-host" />
      {loadState === 'loading' && !holdsStartup && (
        <div
          className="gg-session-frame-placeholder gg-session-frame-loading"
        >
          <LoadingIndicator size="panel" ariaLabel={t('shell.taskFrame.loading')} />
        </div>
      )}
      {/* 两种失败共用一张卡(棘轮:主渲染层手写按钮数冻结):网页版宿主未连接 / 会话页没能启动。 */}
      {(disconnected || loadState === 'error') && (
        <div className="gg-session-frame-placeholder gg-session-frame-error" role="alert">
          <div className="gg-session-frame-error-card">
            <span className="gg-session-frame-error-icon"><AlertCircle size={20} /></span>
            <div className="gg-session-frame-error-title">
              {t(disconnected ? 'shell.taskFrame.hostDisconnectedTitle' : 'shell.taskFrame.errorTitle')}
            </div>
            <div className="gg-session-frame-error-copy">
              {t(disconnected ? 'shell.taskFrame.hostDisconnectedDescription' : 'shell.taskFrame.errorDescription')}
              {disconnected && hostEndpoint && (
                <code className="gg-session-frame-error-endpoint">{hostEndpoint}</code>
              )}
            </div>
            <button
              className="gg-session-frame-retry"
              type="button"
              onClick={() => {
                if (disconnected) void sessionHostClient?.connect().catch(() => undefined)
                else window.location.reload()
              }}
            >
              <RefreshCw size={15} />
              {t('shell.taskFrame.reload')}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
