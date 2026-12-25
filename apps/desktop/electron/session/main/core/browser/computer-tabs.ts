import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { anySignal } from '@gugu/core/shared/anySignal'
import { type WebContents, webContents } from 'electron'
import { log } from '@main/lib/logger'
import { workspaceSession } from '@shared/extensions/app-runtime-protocol'
import { parseExtensionTabKind } from '@shared/extensions/manifest'
import type { ComputerPaneRequest, ComputerPaneTab } from '@shared/events/appEvents'
import { computerTabLink, parseComputerTabLink } from '@gugu/core/shared/ui/guguLink'
import { ownAppPageResource } from '../apps/app-page-resources'
import { bindings } from '../app-pages/bindings'
import { agentRecord, sessionActions } from '../session-extension-services'
import { setAgentBrowserState } from './agent-browser-state'
import { isSupportedBrowserNavigationUrl } from './browser-navigation'
import { acquireBrowserPage } from './browser-page-runtime'
import { browserWebContentsRegistry } from './browser-webcontents-registry'
import { holdTaskPage } from './held-task-page'
import { pageDialogsOf } from './browser-page-dialogs'
import { leavingEnded, mayLeave } from './page-leaving'
import { computerPageView, NO_LOGS, type ComputerPageAction } from './computer-page-view'
import { createComputerTabDirectory, type ComputerTab, type ComputerTabCaller, type Chats } from './computer-tab-directory'
import { readLocalComputerPanes } from './computer-pane-read'

type Caller = ComputerTabCaller & { loadChats(signal: AbortSignal): Promise<Chats> }

function nativeApp(row: ComputerPaneTab): WebContents | undefined {
  const results = [...bindings.values()].filter(binding => {
    if (!binding.metrics.visible || binding.embedderId === null || binding.operator?.kind !== 'person'
      || binding.modal || binding.widget || binding.surface) return false
    return row.scope === 'session'
      ? workspaceSession(binding) === row.scopeId && binding.tabId === row.tabId
      : binding.tabId === row.slot
  })
  if (row.scope === 'chat' && !row.slot) return undefined
  if (results.length !== 1) return undefined
  const binding = results[0]!
  const page = webContents.fromId(binding.pageId)
  if (!page || page.isDestroyed() || page.getType() !== 'webview' || page.hostWebContents?.id !== binding.embedderId) return undefined
  return page.getURL().startsWith(`gugu-ext://${binding.extensionId}/`) ? page : undefined
}

function browserPage(row: ComputerPaneTab): WebContents | undefined {
  if (!row.browserId) return undefined
  const page = browserWebContentsRegistry.browserForConversation(row.browserId, row.scope === 'session'
    ? { kind: 'session', sessionId: row.scopeId }
    : { kind: 'chat', chatId: row.scopeId })
  return page && isWebPage(page.getURL()) ? page : undefined
}

/** A web page, and not this build's own window served by its dev server. */
function isWebPage(url: string): boolean {
  if (!isSupportedBrowserNavigationUrl(url || 'about:blank')) return false
  const own = process.env.VITE_DEV_SERVER_URL
  return !own || !URL.canParse(url) || new URL(url).origin !== new URL(own).origin
}

/**
 * @@@computer-tabs-window — accounts in their own processes: the tabs are in this computer's window, and so are their
 * pages. The account's process names the tab; the window borrows its page and works it with the code here, as it does
 * with no account process. Only what a script asks and what it gets back cross the link (server/window-calls.ts).
 */
export type ComputerPageRequest =
  | { op: 'panes'; request: ComputerPaneRequest }
  | { op: 'pages'; rows: ComputerPaneTab[] }
  | { op: 'open'; id: string; row: ComputerPaneTab; pageKey: string }
  | { op: 'act'; id: string; call: string; action: ComputerPageAction }
  | { op: 'ended'; id: string; call: string }
  | { op: 'closed' | 'release'; id: string }
type PageWindow = (request: ComputerPageRequest) => Promise<unknown>

/** Set in an account's process of this computer only. */
let pageWindow: PageWindow | null = null
export function setComputerPageWindow(call: PageWindow | null): void { pageWindow = call }

/** The tabs in this computer's windows (computer-pane-read.ts); an account's process has no window of its own to ask. */
async function readPanes(request: ComputerPaneRequest, signal: AbortSignal): Promise<ComputerPaneTab[]> {
  if (!pageWindow) return readLocalComputerPanes(request, signal)
  signal.throwIfAborted()
  const rows = await pageWindow({ op: 'panes', request }) as ComputerPaneTab[]
  signal.throwIfAborted()
  return rows
}

const pageKeyOf = (pane: ComputerPaneTab) => {
  const page = resolvePage(pane)
  return page ? String(page.id) : null
}

const addressOf = ({ scope, scopeId, tabId }: ComputerPaneTab) => ({ kind: scope, id: scopeId, tabId })

interface LocalTab extends ComputerTab {
  /** Its page, as long as it is this tab's. */
  page(): WebContents | undefined
  /** Closes it; answers whether it is still there. */
  shut(signal: AbortSignal): Promise<boolean>
  /** Its row in this computer's window; none on a Gugu server. */
  pane?: ComputerPaneTab
  projectId?: string
}
function resolvePage(row: ComputerPaneTab): WebContents | undefined {
  return row.kind === 'app' ? nativeApp(row) : row.kind === 'browser' ? browserPage(row) : undefined
}

/** The one strip this tab is in. */
const only = (projectId: string, { scope, scopeId }: ComputerPaneTab) => ({ projectId, sessionId: scope === 'session' ? scopeId : '', chatIds: scope === 'chat' ? [scopeId] : [] })

/** The one page a session has on a Gugu server, drawn by the server's own browser. */
const SERVER_PAGE = 'server-page'
// An account's process of this computer is built as a server, and has a window all the same.
const onServer = () => process.env.GUGU_SERVER_MODE === '1' && !pageWindow
const serverBrowser = async () => (await import('../apps/session-app-page-host')).accountSessionBrowser()

/** On a Gugu server: its own page, and the tabs beside the session on the desktop that shows it. */
async function serverTabs(sessionId: string, signal: AbortSignal): Promise<LocalTab[]> {
  const [browser, { desktopSessionTabs }] = await Promise.all([serverBrowser(), sessionActions()])
  const own = await browser.existingPage(sessionId) as unknown as WebContents | null
  const beside = await desktopSessionTabs(sessionId, signal), picture = beside.find(tab => tab.kind === 'task-page')
  const address = (tabId: string) => ({ kind: 'session' as const, id: sessionId, tabId })
  return [
    ...(own ? [{ address: address(SERVER_PAGE), kind: 'browser' as const, title: own.getTitle(), pageKey: `${SERVER_PAGE}:${sessionId}`,
      page: () => own.isDestroyed() ? undefined : own,
      shut: async (request: AbortSignal) => {
        await browser.closeSession(sessionId)
        if (picture) await desktopSessionTabs(sessionId, request, picture.tab_id)
        return false
      } }] : []),
    ...beside.filter(tab => tab.closable && tab !== picture).map((tab): LocalTab => ({
      address: address(tab.tab_id), title: tab.title, closeOnly: true, page: () => undefined,
      kind: tab.kind === 'browser' ? 'browser' : parseExtensionTabKind(tab.kind) ? 'app' : 'file',
      shut: async request => (await desktopSessionTabs(sessionId, request, tab.tab_id)).some(one => one.tab_id === tab.tab_id),
    })),
  ]
}

async function projectOf(caller: Pick<ComputerTabCaller, 'sessionId'>): Promise<string> {
  const session = await agentRecord(caller.sessionId)
  if (!session) throw new Error('This session has no tabs on this computer')
  return session.projectId
}

async function readTabs(caller: ComputerTabCaller, chats: Chats, signal: AbortSignal): Promise<LocalTab[]> {
  const projectId = await projectOf(caller)
  if (onServer()) return serverTabs(caller.sessionId, signal)
  const rows = await readPanes({ projectId, sessionId: caller.sessionId, chatIds: [...chats.keys()] }, signal)
  const mine = rows.filter(pane => ['browser', 'app', 'file'].includes(pane.kind) && /^[\w-]{1,128}$/.test(pane.tabId) && typeof pane.title === 'string'
    && (pane.scope === 'session' ? pane.scopeId === caller.sessionId : pane.scope === 'chat' && chats.has(pane.scopeId)))
  const keys = pageWindow && mine.length ? await pageWindow({ op: 'pages', rows: mine }) as (string | null)[] : mine.map(pageKeyOf)
  return mine.map((pane, at): LocalTab => ({
    address: addressOf(pane),
    kind: pane.kind as LocalTab['kind'], title: pane.title, phone: pane.phone, ...(pane.kind === 'file' ? { closeOnly: true } : {}), ...(keys[at] ? { pageKey: keys[at] } : {}),
    pane, projectId, page: () => resolvePage(pane),
    shut: async request => (await readPanes({ ...only(projectId, pane), close: pane.tabId }, request)).some(row => row.tabId === pane.tabId),
  }))
}

/** An App's page drawn for the agent alone (@@@agent-stage) is drawn no longer. */
async function rest({ kind, pane, projectId }: LocalTab): Promise<void> {
  if (kind === 'app' && pane && projectId) await readPanes({ ...only(projectId, pane), rest: pane.tabId }, AbortSignal.timeout(5_000))
}

async function open(tab: ComputerTab, signal: AbortSignal) {
  const { shut } = tab as LocalTab
  const closeTab = async (request: AbortSignal) => {
    if (await shut(request)) throw new Error('The tab stayed open: its person was asked, and kept it')
  }
  if (!tab.pageKey) {
    return { closeTab, release() {}, onClose: () => () => {},
      act: () => Promise.reject(new Error(tab.kind === 'app' && !tab.closeOnly
        ? 'That App did not come up here: its window may be minimized, or the App does not load'
        : 'That tab shows no page to work from here; all it can do is close()')) }
  }
  return { closeTab, ...(pageWindow ? await borrowInWindow(pageWindow, tab as LocalTab, signal) : borrow(tab as LocalTab, signal)) }
}

/** A session's own web page is what its people watch while the agent works. */
const holdIfWatched = ({ address, kind, pane }: LocalTab, signal: AbortSignal) =>
  address.kind === 'session' && kind === 'browser' ? holdTaskPage(address.id, signal, pane?.browserId) : undefined

/** The page of a tab of this window, borrowed: worked by fixed commands, drawn while it is held. */
function borrow(tab: LocalTab, signal: AbortSignal) {
  const { pane, page: pageNow } = tab
  const page = pageNow()
  if (!page || pane && String(page.id) !== tab.pageKey) throw new Error('That tab is not available')
  signal.throwIfAborted()
  const live = () => {
    signal.throwIfAborted()
    if (pageNow() !== page) throw new Error('The page is no longer open in that tab')
  }
  // A browser tab runs on while nobody looks at it; an App's page is drawn for as long as it is lent (`wake`).
  const runtime = pane?.kind === 'browser' ? acquireBrowserPage(page) : undefined
  if (pane?.kind === 'browser' && !runtime) throw new Error('That tab is not available')
  // A web tab just opened has no address yet; an App's page always has.
  const own = tab.kind === 'app' ? new URL(page.getURL()).host : undefined
  let view: ReturnType<typeof computerPageView>
  try {
    view = computerPageView(page, runtime
      ? { ready: runtime.ready, capture: params => runtime.capture(params), leaving: pageDialogsOf(page) }
      : { ready: Promise.resolve(), capture: params => page.debugger.sendCommand('Page.captureScreenshot', params), touch: tab.phone,
        ...(own ? { allows: (url: string) => URL.canParse(url) && new URL(url).protocol === 'gugu-ext:' && new URL(url).host === own } : {}) })
  } catch (error) { runtime?.dispose(); throw error }
  const show = (state: 'idle' | 'lent' | 'driving') => { if (runtime && pane?.browserId) setAgentBrowserState(pane.browserId, state) }
  show('lent')
  const worked = holdIfWatched(tab, signal)
  return {
    onClose(close: () => void) {
      page.once('destroyed', close)
      const unbind = tab.kind === 'app' ? ownAppPageResource(page.id, {
        close,
        layout: () => { if (pageNow() !== page) close() },
      }) : undefined
      return () => { unbind?.(); if (!page.isDestroyed()) page.removeListener('destroyed', close) }
    },
    async release() {
      try { await view.release() } finally { runtime?.dispose(); show('idle'); await rest(tab) }
    },
    async act(action: ComputerPageAction, request: AbortSignal): Promise<unknown> {
      request.throwIfAborted()
      live()
      if (tab.kind === 'app' && (action.kind === 'navigate' || action.kind === 'history' && action.go !== 'reload')) {
        throw new Error('An App tab stays on its App: no goto, back or forward')
      }
      if (tab.kind === 'app' && action.kind === 'evaluate') throw new Error('An App tab is read and worked, not run code in')
      runtime?.setActive(true)
      show('driving')
      worked?.()
      const go = action.kind === 'navigate' ? () => page.loadURL(action.url)
        : action.kind === 'history' ? { reload: () => page.reload(), back: () => page.navigationHistory.goBack(), forward: () => page.navigationHistory.goForward() }[action.go] : undefined
      if (go) mayLeave(page, go)
      try {
        const answer = await view.act(action, request), binding = tab.kind === 'app' && action.kind === 'logs' ? bindings.get(page.id) : undefined
        if (!binding?.reports.length) return answer
        return [...binding.reports.splice(0).map(said => `App reported ${said}`), ...(answer === NO_LOGS ? [] : [answer])].join('\n')
      } finally {
        // The call ends as soon as the page is known to ask, in the middle of the turn in which Electron asks here.
        if (go) setImmediate(leavingEnded, page, go)
        runtime?.setActive(false); show('lent')
      }
    },
  }
}

/** The same lease, held by the window of this computer: what is asked goes there, and the answer comes back. */
async function borrowInWindow(window: PageWindow, tab: LocalTab, signal: AbortSignal) {
  const id = randomUUID()
  await window({ op: 'open', id, row: tab.pane!, pageKey: tab.pageKey! })
  // The session's live window is listed by the process that holds the session (live-window-sources.ts).
  const worked = holdIfWatched(tab, signal)
  return {
    onClose(close: () => void) {
      let listening = true
      // Answers when the page is gone; fails when the window is, and its pages with it.
      const gone = () => { if (listening) close() }
      void window({ op: 'closed', id }).then(gone, gone)
      return () => { listening = false }
    },
    async release() {
      try { await window({ op: 'release', id }) } finally { await rest(tab) }
    },
    async act(action: ComputerPageAction, request: AbortSignal): Promise<unknown> {
      request.throwIfAborted()
      const call = randomUUID()
      // Its signal ends when the call is stopped, and also after it is answered. The window is told either way:
      // what it shows on the page ("Working in the page") lasts until then.
      request.addEventListener('abort', () => {
        void window({ op: 'ended', id, call }).catch(error => log.warn('The window was not told a page call ended', { error: String(error) }))
      }, { once: true })
      worked?.()
      return window({ op: 'act', id, call, action })
    },
  }
}

/** What this window holds for its account's process. */
const lent = new Map<string, { account: string; pageKey: string; lease: ReturnType<typeof borrow>; lifetime: AbortController; gone: PromiseWithResolvers<void>; off(): void; calls: Map<string, AbortController> }>()

async function giveBack(id: string): Promise<void> {
  const one = lent.get(id)
  if (!one) return
  lent.delete(id)
  one.lifetime.abort(new Error('The page was given back'))
  try { await one.lease.release() } finally { one.off(); one.gone.resolve() }
}

/** The link to that account's process is gone: it can no longer give its pages back, so they are taken back here. */
export function giveBackAccountPages(account: string): void {
  for (const [id, one] of lent) {
    if (one.account === account) void giveBack(id).catch(error => log.warn('A page was not given back', { error: String(error) }))
  }
}

/** In the window: what its account's process asks of one of its tabs. */
export async function answerComputerPageRequest(request: ComputerPageRequest, account: string): Promise<unknown> {
  switch (request.op) {
    case 'panes': return readLocalComputerPanes(request.request, AbortSignal.timeout(10_000))
    case 'pages': return request.rows.map(pageKeyOf)
    case 'open': {
      const { row, pageKey } = request
      // A process that ended without giving a page back must not keep it from the next one.
      await Promise.all([...lent].filter(([, one]) => one.pageKey === pageKey).map(([id]) => giveBack(id)))
      const lifetime = new AbortController()
      // No project: what is drawn for the agent alone is rested by the process that asked (`rest`).
      const lease = borrow({
        address: addressOf(row), kind: row.kind as LocalTab['kind'], title: row.title, phone: row.phone, pageKey,
        pane: row, page: () => resolvePage(row), shut: async () => true,
      }, lifetime.signal)
      const off = lease.onClose(() => { void giveBack(request.id).catch(error => log.warn('A closed page was not given back', { error: String(error) })) })
      lent.set(request.id, { account, pageKey, lease, lifetime, gone: Promise.withResolvers<void>(), off, calls: new Map() })
      return null
    }
    case 'act': {
      const one = lent.get(request.id)
      if (!one) throw new Error('That tab is not available')
      const call = new AbortController()
      one.calls.set(request.call, call)
      return one.lease.act(request.action, anySignal([one.lifetime.signal, call.signal]))
    }
    case 'ended': {
      const calls = lent.get(request.id)?.calls
      calls?.get(request.call)?.abort(new Error('The call was stopped'))
      calls?.delete(request.call)
      return null
    }
    case 'closed': await lent.get(request.id)?.gone.promise; return null
    case 'release': await giveBack(request.id); return null
  }
}

const directory = createComputerTabDirectory<ComputerPageAction, unknown>({
  readTabs,
  ownChats: (caller, signal) => (caller as Caller).loadChats(signal),
  open,
  async wake(tab, signal) {
    const { pane, projectId, page } = tab as LocalTab
    if (!pane || !projectId) return
    await readPanes({ ...only(projectId, pane), wake: pane.tabId }, signal)
    if (tab.kind !== 'app') return
    const there = async () => pageWindow ? !!(await pageWindow({ op: 'pages', rows: [pane] }) as (string | null)[])[0] : !!page()
    for (let tries = 0; tries < 80 && !await there(); tries++) await sleep(100, undefined, { signal })
    if (!await there()) await rest(tab as LocalTab)
  },
})

/** A new browser tab beside the caller's session; answers its link. */
async function openBrowserTab(caller: Caller, url: string, signal: AbortSignal): Promise<string> {
  if (!isWebPage(url)) throw new Error('createBrowserTab opens a web page: give a whole http(s) address')
  const projectId = await projectOf(caller)
  const { openSessionBrowserPane, showSessionAppPageOnDesktop } = await sessionActions()
  if (onServer()) {
    const browser = await serverBrowser(), link = computerTabLink({ kind: 'session', id: caller.sessionId, tabId: SERVER_PAGE })
    if (await browser.existingPage(caller.sessionId)) throw new Error(`A session on a Gugu server has one web page at a time, and yours is open. Go on in it: (await cua.getTab("${link}")).goto(url)`)
    await browser.pageFor(caller.sessionId, url, signal)
    // The person sees it where they look at this session, and can take it over there.
    void showSessionAppPageOnDesktop(caller.sessionId).catch((error: unknown) => log.warn('Session page could not be shown on the desktop', { error: String(error) }))
    return link
  }
  const browserId = await openSessionBrowserPane({ projectId, sessionId: caller.sessionId }, url, signal, undefined, true)
  const rows = await readPanes({ projectId, sessionId: caller.sessionId, chatIds: [] }, signal)
  const row = rows.find(candidate => candidate.scope === 'session' && candidate.browserId === browserId)
  if (!row) throw new Error('The new tab was closed before it could be used')
  return computerTabLink({ kind: 'session', id: caller.sessionId, tabId: row.tabId })
}

/** The browser in a web tab beside this session, by the tab's link; none when the session has no such tab. A Gugu server has no tabs to tell apart. */
export async function browserOfTab(sessionId: string, link: string, signal: AbortSignal): Promise<string | undefined> {
  const address = parseComputerTabLink(link)
  if (address?.kind !== 'session' || address.id !== sessionId || onServer()) return undefined
  const rows = await readPanes({ projectId: await projectOf({ sessionId }), sessionId, chatIds: [] }, signal)
  return rows.find(row => row.scope === 'session' && row.scopeId === sessionId && row.tabId === address.tabId)?.browserId
}

/** Main/session host only. The sessionpage bridge binds immutable identity and its lifetime. */
export function bindComputerTabDirectory(caller: Caller) {
  return {
    list: (signal: AbortSignal) => directory.list(caller, signal),
    borrow: (link: string, signal: AbortSignal) => directory.acquire(caller, link, signal),
    open: (url: string, signal: AbortSignal) => openBrowserTab(caller, url, signal),
  }
}
