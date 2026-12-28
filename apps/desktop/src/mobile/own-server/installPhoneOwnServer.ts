// @@@own-server - the phone's half of connecting to a typed server: it is saved in this WebView's storage, where
// `ownServer()` reads it, and handed to native code that calls the backend. Changing the server reloads the page.
import { Capacitor, registerPlugin } from '@capacitor/core'
import { PHONE_OWN_SERVER_KEY as STORAGE_KEY, type OwnServer } from '@gugu/core/cloud/ownServer'
import { readServerAnswer } from '@gugu/core/cloud/optionalServices'
import { keepServerAnswer, SERVER_ANSWER_KEY } from '@gugu/core/cloud/serverAnswer'
import { openCarriedLink } from '@/platform/capacitorOpenedLinks'
import { rendererLogger } from '@/lib/platform/log'
import { probeServer, type OwnServerFault, type OwnServerHost, type OwnServerProbe } from '../../../shared/own-server'
import { BRAND_KEY, BRAND_POSTER_KEY, forgetLook, storeLook } from '../../../shared/brand-storage'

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

export const phoneOwnServerHost: OwnServerHost = {
  probe,
  async connect(url, link, look) {
    const answer = await probe(url)
    if (!answer.ok) return answer
    // Without it the page there draws as for an unanswered server, which its own read then corrects.
    const theirs = await readServerAnswer(answer.server, (input, init) => fetch(input, init))
      .catch((error: unknown) => { rendererLogger('own-server').warn({ error: String(error) }, 'capabilities not read before the move'); return null })
    // Saved first: on iOS the native side answers by rebuilding the page, which reads this.
    const before = [BRAND_KEY, BRAND_POSTER_KEY, SERVER_ANSWER_KEY].map(key => [key, localStorage.getItem(key)] as const)
    // A phone's page storage is one for every server: what the last one wore does not go along to the next.
    if (look) storeLook(localStorage, look)
    else forgetLook(localStorage)
    if (theirs) keepServerAnswer(localStorage, answer.server.url, theirs)
    localStorage.setItem(STORAGE_KEY, JSON.stringify(answer.server))
    if (link) localStorage.setItem(LINK_KEY, link)
    await native.set(answer.server).catch((error: unknown) => {
      localStorage.removeItem(STORAGE_KEY)
      localStorage.removeItem(LINK_KEY)
      // Still on the server it was on, so still in that one's look.
      for (const [key, value] of before) if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value)
      throw error
    })
    location.reload()
    return answer
  },
  async leave() {
    localStorage.removeItem(STORAGE_KEY)
    forgetLook(localStorage)
    await native.clear()
    location.reload()
  },
}

export function openCarriedOverLink(): void {
  const link = localStorage.getItem(LINK_KEY)
  if (!link) return
  localStorage.removeItem(LINK_KEY)
  openCarriedLink(link)
}

if (Capacitor.isNativePlatform()) {
  Object.assign(globalThis, { guguOwnServerHost: phoneOwnServerHost })
  openCarriedOverLink()
}
