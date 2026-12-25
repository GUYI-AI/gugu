import { setTimeout as sleep } from 'node:timers/promises'
import { type WebContents, webContents } from 'electron'
import { log } from '@main/lib/logger'
import { workspaceSession } from '@shared/extensions/app-runtime-protocol'
import { parseExtensionTabKind } from '@shared/extensions/manifest'
import type { ComputerPaneTab } from '@shared/events/appEvents'
import { computerTabLink } from '@gugu/core/shared/ui/guguLink'
import { ownAppPageResource } from '../apps/app-page-resources'
import { bindings } from '../app-pages/bindings'
import { agentRecord, sessionActions } from '../session-extension-services'
import { setAgentBrowserState } from './agent-browser-state'
import { isSupportedBrowserNavigationUrl } from './browser-navigation'
import { acquireBrowserPage } from './browser-page-runtime'
import { browserWebContentsRegistry } from './browser-webcontents-registry'
import { holdTaskPage } from './held-task-page'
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
const onServer = () => process.env.GUGU_SERVER_MODE === '1'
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

async function projectOf(caller: ComputerTabCaller): Promise<string> {
  const session = await agentRecord(caller.sessionId)
  if (!session) throw new Error('This session has no tabs on this computer')
  return session.projectId
}

async function readTabs(caller: ComputerTabCaller, chats: Chats, signal: AbortSignal): Promise<LocalTab[]> {
  const projectId = await projectOf(caller)
  if (onServer()) return serverTabs(caller.sessionId, signal)
  const rows = await readLocalComputerPanes({ projectId, sessionId: caller.sessionId, chatIds: [...chats.keys()] }, signal)
  const mine = rows.filter(pane => ['browser', 'app', 'file'].includes(pane.kind) && /^[\w-]{1,128}$/.test(pane.tabId) && typeof pane.title === 'string'
    && (pane.scope === 'session' ? pane.scopeId === caller.sessionId : pane.scope === 'chat' && chats.has(pane.scopeId)))
  return mine.map((pane): LocalTab => { const pageKey = pageKeyOf(pane); return {
    address: addressOf(pane),
    kind: pane.kind as LocalTab['kind'], title: pane.title, phone: pane.phone, ...(pane.kind === 'file' ? { closeOnly: true } : {}), ...(pageKey ? { pageKey } : {}),
    pane, projectId, page: () => resolvePage(pane),
    shut: async request => (await readLocalComputerPanes({ ...only(projectId, pane), close: pane.tabId }, request)).some(row => row.tabId === pane.tabId),
  } })
}

/** An App's page drawn for the agent alone (@@@agent-stage) is drawn no longer. */
async function rest({ kind, pane, projectId }: LocalTab): Promise<void> {
  if (kind === 'app' && pane && projectId) await readLocalComputerPanes({ ...only(projectId, pane), rest: pane.tabId }, AbortSignal.timeout(5_000))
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
  return { closeTab, ...borrow(tab as LocalTab, signal) }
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
      ? { ready: runtime.ready, capture: params => runtime.capture(params) }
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
      try {
        const answer = await view.act(action, request), binding = tab.kind === 'app' && action.kind === 'logs' ? bindings.get(page.id) : undefined
        if (!binding?.reports.length) return answer
        return [...binding.reports.splice(0).map(said => `App reported ${said}`), ...(answer === NO_LOGS ? [] : [answer])].join('\n')
      } finally { runtime?.setActive(false); show('lent') }
    },
  }
}

const directory = createComputerTabDirectory<ComputerPageAction, unknown>({
  readTabs,
  ownChats: (caller, signal) => (caller as Caller).loadChats(signal),
  open,
  async wake(tab, signal) {
    const { pane, projectId, page } = tab as LocalTab
    if (!pane || !projectId) return
    await readLocalComputerPanes({ ...only(projectId, pane), wake: pane.tabId }, signal)
    if (tab.kind !== 'app') return
    for (let tries = 0; tries < 80 && !page(); tries++) await sleep(100, undefined, { signal })
    if (!page()) await rest(tab as LocalTab)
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
  const rows = await readLocalComputerPanes({ projectId, sessionId: caller.sessionId, chatIds: [] }, signal)
  const row = rows.find(candidate => candidate.scope === 'session' && candidate.browserId === browserId)
  if (!row) throw new Error('The new tab was closed before it could be used')
  return computerTabLink({ kind: 'session', id: caller.sessionId, tabId: row.tabId })
}

/** Main/session host only. The sessionpage bridge binds immutable identity and its lifetime. */
export function bindComputerTabDirectory(caller: Caller) {
  return {
    list: (signal: AbortSignal) => directory.list(caller, signal),
    borrow: (link: string, signal: AbortSignal) => directory.acquire(caller, link, signal),
    open: (url: string, signal: AbortSignal) => openBrowserTab(caller, url, signal),
  }
}
