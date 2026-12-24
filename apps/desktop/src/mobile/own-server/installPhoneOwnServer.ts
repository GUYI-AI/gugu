// @@@own-server - the phone's half: the typed server lives in this WebView's storage and is read before any module asks
// for the backend, so this import runs ahead of the app. Native code that calls the backend gets the same pair.
// Changing the server reloads the page.
import { Capacitor, registerPlugin } from '@capacitor/core'
import { parseOwnServer, type OwnServer } from '@gugu/core/cloud/ownServer'
import { probeServer, type OwnServerHost, type OwnServerProbe } from '../../../shared/own-server'

const STORAGE_KEY = 'gugu.own-server'
const native = registerPlugin<{ set(server: OwnServer): Promise<void>; clear(): Promise<void> }>('GuguOwnServer')

async function probe(url: string): Promise<OwnServerProbe> {
  // Phones connect over HTTPS only: the app's own page is a secure origin and native code refuses plain HTTP.
  if (!url.startsWith('https:')) return { ok: false, fault: 'no-https' }
  if (!navigator.onLine) return { ok: false, fault: 'offline' }
  return probeServer(url, (input, init) => fetch(input, init))
}

export const phoneOwnServerHost: OwnServerHost = {
  probe,
  async connect(url) {
    const answer = await probe(url)
    if (!answer.ok) return answer
    // Saved first: on iOS the native side answers by rebuilding the page, which reads this.
    localStorage.setItem(STORAGE_KEY, JSON.stringify(answer.server))
    await native.set(answer.server).catch((error: unknown) => { localStorage.removeItem(STORAGE_KEY); throw error })
    location.reload()
    return answer
  },
  async leave() {
    localStorage.removeItem(STORAGE_KEY)
    await native.clear()
    location.reload()
  },
}

if (Capacitor.isNativePlatform()) {
  Object.assign(globalThis, {
    guguOwnServer: parseOwnServer(localStorage.getItem(STORAGE_KEY)),
    guguOwnServerHost: phoneOwnServerHost,
  })
}
