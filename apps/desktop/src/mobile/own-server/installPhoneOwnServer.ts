// @@@own-server - the phone's half of connecting to a typed server: it is saved in this WebView's storage, where
// `ownServer()` reads it, and handed to native code that calls the backend. Changing the server reloads the page and
// signs nobody out: each server's sign-ins are kept (lib/account/phonePageSignIns.ts).
import { Capacitor, registerPlugin } from '@capacitor/core'
import { ownServer, parseOwnServer, PHONE_OWN_SERVER_KEY as STORAGE_KEY, type OwnServer } from '@gugu/core/cloud/ownServer'
import { readServerAnswer } from '@gugu/core/cloud/optionalServices'
import { keepServerAnswer, SERVER_ANSWER_KEY, type ServerAnswer } from '@gugu/core/cloud/serverAnswer'
import { openCarriedLink } from '@/platform/capacitorOpenedLinks'
import { phoneServerMoveEntry, phoneSignInsEntry } from '@/platform/mobileRuntimeRegistry'
import { rendererLogger } from '@/lib/platform/log'
import { probeServer, type OwnServerFault, type OwnServerHost, type OwnServerProbe } from '../../../shared/own-server'
import { BRAND_KEY, BRAND_POSTER_KEY, forgetLook, storeLook, type StoredLook } from '../../../shared/brand-storage'

// A link that goes along to the new server waits here over the reload, and is read once.
const LINK_KEY = 'gugu.own-server-link'

const native = registerPlugin<{
  set(server: OwnServer): Promise<void>
  clear(): Promise<void>
  certificateFault(options: { url: string }): Promise<{ fault: Extract<OwnServerFault, 'cert' | 'cert-expired'> | '' }>
}>('GuguOwnServer')

async function probe(url: string): Promise<OwnServerProbe> {
  // Phones connect over HTTPS only: the app's own page is a secure origin and native code refuses plain HTTP.
  if (!url.startsWith('https:')) return { ok: false, fault: 'no-https' }
  if (!navigator.onLine) return { ok: false, fault: 'offline' }
  const answer = await probeServer(url, (input, init) => fetch(input, init))
  if (answer.ok || answer.fault !== 'silent') return answer
  // The WebView's fetch says only that it failed. A native handshake, under the same system trust, says when the
  // certificate was why.
  const { fault } = await native.certificateFault({ url }).catch(() => ({ fault: '' as const }))
  return fault ? { ok: false, fault } : answer
}

/** What the page that starts on another server is given; `server` null is the official one. */
interface Move { server: OwnServer | null; account?: string; link?: string; look?: StoredLook; theirs?: ServerAnswer | null }

/**
 * @@@phone-move - every way to another server. The account shown goes out of the page first, still signed in
 * (sessionCoordinator.setAside), so nothing said about the next server can meet its sign-in; then the server is saved,
 * native code told, and the page loaded again, on `account` or else on the one last shown there. False: nothing moved.
 */
async function move({ server, account, link, look, theirs }: Move): Promise<boolean> {
  // Loaded when used: this module comes first in the App's import graph.
  const { sessionCoordinator } = await import('@/lib/sessionCoordinator')
  const putBack = await sessionCoordinator.setAside()
  if (!putBack) return false
  const signIns = phoneSignInsEntry.get()
  const before = [STORAGE_KEY, LINK_KEY, BRAND_KEY, BRAND_POSTER_KEY, SERVER_ANSWER_KEY].map(key => [key, localStorage.getItem(key)] as const)
  try {
    signIns.arriveAt(account ?? await signIns.lastShownOn(server?.url ?? null))
    // A phone's page storage is one for every server: what the last one wore does not go along to the next.
    if (look) storeLook(localStorage, look)
    else forgetLook(localStorage)
    if (server) {
      if (theirs) keepServerAnswer(localStorage, server.url, theirs)
      // Saved first: on iOS the native side answers by rebuilding the page, which reads this.
      localStorage.setItem(STORAGE_KEY, JSON.stringify(server))
      if (link) localStorage.setItem(LINK_KEY, link)
      await native.set(server)
    } else {
      localStorage.removeItem(STORAGE_KEY)
      await native.clear()
    }
  } catch (error) {
    signIns.arriveAt(null)
    // Still on the server it was on, so still in that one's look.
    for (const [key, value] of before) if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value)
    await putBack()
    throw error
  }
  location.reload()
  return true
}

/** Without it the page there draws as for an unanswered server, which its own read then corrects. */
const answerOf = (server: OwnServer): Promise<ServerAnswer | null> => readServerAnswer(server, (input, init) => fetch(input, init))
  .catch((error: unknown) => { rendererLogger('own-server').warn({ error: String(error) }, 'capabilities not read before the move'); return null })

/** A kept account on another server is shown there (platform.moveToPageSignIn). */
async function moveToAccount(accountId: string, url: string | null): Promise<void> {
  if (url === null) { await move({ server: null, account: accountId }); return }
  const answer = await probe(url)
  if (!answer.ok) {
    const { i18n } = await import('@/i18n/runtime')
    throw new Error(i18n.t(`ownServer.fault.${answer.fault}`, { ns: 'main' }))
  }
  const { edition } = await import('@gugu/edition/renderer')
  const look = await edition.login.serverLook?.(answer.server)
    .catch((error: unknown) => { rendererLogger('own-server').warn({ error: String(error) }, 'server look not read'); return null })
  await move({ server: answer.server, account: accountId, look: look ?? undefined, theirs: await answerOf(answer.server) })
}
phoneServerMoveEntry.register(moveToAccount)

export const phoneOwnServerHost: OwnServerHost = {
  keepsSignIns: true,
  probe,
  async connect(url, link, look) {
    const answer = await probe(url)
    if (!answer.ok) return answer
    return await move({ server: answer.server, link, look, theirs: await answerOf(answer.server) }) ? answer : { ok: false, fault: 'kept' }
  },
  async leave() {
    await move({ server: null })
  },
}

export function openCarriedOverLink(): void {
  const link = localStorage.getItem(LINK_KEY)
  if (!link) return
  localStorage.removeItem(LINK_KEY)
  openCarriedLink(link)
}

/** What a server declares can change: asked again at each start, saved for the next one. */
export async function askServerAgain(): Promise<void> {
  const current = ownServer()
  if (!current) return
  const answer = await probe(current.url)
  // The person may have moved on while it was answering.
  if (answer.ok && parseOwnServer(localStorage.getItem(STORAGE_KEY))?.url === current.url) localStorage.setItem(STORAGE_KEY, JSON.stringify(answer.server))
}

if (Capacitor.isNativePlatform()) {
  void askServerAgain().catch((error: unknown) => { rendererLogger('own-server').warn({ error: String(error) }, 'the server was not asked again') })
  Object.assign(globalThis, { guguOwnServerHost: phoneOwnServerHost })
  openCarriedOverLink()
}
