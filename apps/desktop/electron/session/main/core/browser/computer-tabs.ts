import { type WebContents, webContents } from 'electron'
import { workspaceSession } from '@shared/extensions/app-runtime-protocol'
import type { ComputerPaneTab } from '@shared/events/appEvents'
import { computerTabLink } from '@gugu/core/shared/ui/guguLink'
import { ownAppPageResource } from '../apps/app-page-resources'
import { bindings } from '../app-pages/bindings'
import { agentRecord, sessionActions } from '../session-extension-services'
import { setAgentBrowserState } from './agent-browser-state'
import { isSupportedBrowserNavigationUrl } from './browser-navigation'
import { acquireBrowserPage } from './browser-page-runtime'
import { browserWebContentsRegistry } from './browser-webcontents-registry'
import { computerPageView, type ComputerPageAction } from './computer-page-view'
import { createComputerTabDirectory, type ComputerTab, type ComputerTabCaller, type Groups } from './computer-tab-directory'
import { readLocalComputerPanes } from './computer-pane-read'

type Caller = ComputerTabCaller & { loadGroups(signal: AbortSignal): Promise<Groups> }

function nativeApp(row: ComputerPaneTab): WebContents | undefined {
  const results = [...bindings.values()].filter(binding => {
    if (!binding.metrics.visible || binding.embedderId === null || binding.operator?.kind !== 'person'
      || binding.modal || binding.widget || binding.surface) return false
    return row.scope === 'session'
      ? workspaceSession(binding) === row.scopeId && binding.tabId === row.tabId
      : binding.resourceChat === row.scopeId && binding.tabId === row.slot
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

type LocalTab = ComputerTab & { pane: ComputerPaneTab; projectId: string }
function resolvePage(row: ComputerPaneTab): WebContents | undefined {
  return row.kind === 'app' ? nativeApp(row) : row.kind === 'browser' ? browserPage(row) : undefined
}

/** The one strip this tab is in. */
const only = ({ projectId, pane: { scope, scopeId } }: LocalTab) => ({ projectId, sessionId: scope === 'session' ? scopeId : '', chatIds: scope === 'chat' ? [scopeId] : [] })

async function projectOf(caller: ComputerTabCaller): Promise<string> {
  const session = await agentRecord(caller.sessionId)
  if (!session) throw new Error('This session has no tabs on this computer')
  return session.projectId
}

async function readTabs(caller: ComputerTabCaller, groups: Groups, signal: AbortSignal): Promise<LocalTab[]> {
  const projectId = await projectOf(caller)
  const rows = await readLocalComputerPanes({ projectId, sessionId: caller.sessionId, chatIds: [...groups.keys()] }, signal)
  return rows.flatMap((pane): LocalTab[] => {
    if (!['browser', 'app', 'file'].includes(pane.kind) || !/^[\w-]{1,128}$/.test(pane.tabId) || typeof pane.title !== 'string') return []
    if (!(pane.scope === 'session' ? pane.scopeId === caller.sessionId : pane.scope === 'chat' && groups.has(pane.scopeId))) return []
    const page = resolvePage(pane)
    return [{
      address: { kind: pane.scope, id: pane.scopeId, tabId: pane.tabId },
      kind: pane.kind, title: pane.title, phone: pane.phone, pane, projectId, ...(page ? { pageKey: String(page.id) } : {}),
    }]
  })
}

async function open(tab: ComputerTab, signal: AbortSignal) {
  const { pane } = tab as LocalTab
  const page = resolvePage(pane)
  if (!page || String(page.id) !== tab.pageKey) throw new Error('That tab is not available')
  signal.throwIfAborted()
  const live = () => {
    signal.throwIfAborted()
    if (resolvePage(pane) !== page) throw new Error('The page is no longer open in that tab')
  }
  // A browser tab runs on while nobody looks at it; an App's page is worked where it is shown.
  const runtime = tab.kind === 'browser' ? acquireBrowserPage(page) : undefined
  if (tab.kind === 'browser' && !runtime) throw new Error('That tab is not available')
  const own = new URL(page.getURL()).host
  let view: ReturnType<typeof computerPageView>
  try {
    view = computerPageView(page, runtime
      ? { ready: runtime.ready, capture: params => runtime.capture(params) }
      : { ready: Promise.resolve(), capture: params => page.debugger.sendCommand('Page.captureScreenshot', params), touch: pane.phone,
        allows: url => URL.canParse(url) && new URL(url).protocol === 'gugu-ext:' && new URL(url).host === own })
  } catch (error) { runtime?.dispose(); throw error }
  const show = (state: 'idle' | 'lent' | 'driving') => { if (runtime && pane.browserId) setAgentBrowserState(pane.browserId, state) }
  show('lent')
  return {
    onClose(close: () => void) {
      page.once('destroyed', close)
      const unbind = tab.kind === 'app' ? ownAppPageResource(page.id, {
        close,
        layout: () => { if (resolvePage(pane) !== page) close() },
      }) : undefined
      return () => { unbind?.(); if (!page.isDestroyed()) page.removeListener('destroyed', close) }
    },
    async release() {
      try { await view.release() } finally { runtime?.dispose(); show('idle') }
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
      try { return await view.act(action, request) } finally { runtime?.setActive(false); show('lent') }
    },
    async closeTab(request: AbortSignal) {
      live()
      await readLocalComputerPanes({ ...only(tab as LocalTab), close: pane.tabId }, request)
    },
  }
}

const directory = createComputerTabDirectory<ComputerPageAction, unknown>({
  readTabs,
  ownGroups: (caller, signal) => (caller as Caller).loadGroups(signal),
  open,
  async wake(tab, signal) {
    await readLocalComputerPanes({ ...only(tab as LocalTab), wake: tab.address.tabId }, signal)
  },
  server: false,
})

/** A new browser tab beside the caller's session; answers its link. */
async function openBrowserTab(caller: Caller, url: string, signal: AbortSignal): Promise<string> {
  if (!isWebPage(url)) throw new Error('createBrowserTab opens a web page: give a whole http(s) address')
  const projectId = await projectOf(caller)
  const { openSessionBrowserPane } = await sessionActions()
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
