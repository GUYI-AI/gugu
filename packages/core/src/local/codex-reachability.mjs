import http from 'node:http'
// Runs in the Codex adapter child, which is outside egress: the question is what Codex's own environment can reach.
// eslint-disable-next-line @typescript-eslint/no-restricted-imports
import tls from 'node:tls'

/**
 * Codex's "workspace routing discovery failed" covers both "never reached ChatGPT" and "ChatGPT said no". One connection
 * to the same host, over the same proxy variables Codex was given, tells them apart.
 *
 * `null` = cannot tell, and the caller says what it said before: a SOCKS or unparsable proxy, or a certificate this
 * process does not trust while Codex (system store) might.
 */
const HOST = 'chatgpt.com'
const TIMEOUT_MS = 5_000

/** @param {Record<string, string | undefined>} env */
function proxyFor(env) {
  const bypass = (env.NO_PROXY ?? env.no_proxy ?? '').split(',').map(entry => entry.trim().replace(/^\*?\./, '')).filter(Boolean)
  if (bypass.some(entry => entry === '*' || HOST === entry || HOST.endsWith(`.${entry}`))) return null
  return env.HTTPS_PROXY || env.https_proxy || env.ALL_PROXY || env.all_proxy || null
}

/** @param {URL} proxy @returns {Promise<import('node:net').Socket>} */
function tunnel(proxy) {
  return new Promise((resolve, reject) => {
    const auth = proxy.username
      ? { 'Proxy-Authorization': `Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64')}` }
      : {}
    // eslint-disable-next-line no-restricted-syntax
    const request = http.request({
      host: proxy.hostname, port: proxy.port || 80, method: 'CONNECT', path: `${HOST}:443`,
      headers: { Host: `${HOST}:443`, ...auth }, timeout: TIMEOUT_MS,
    })
    request.on('connect', (response, socket) => {
      if (response.statusCode === 200) return resolve(socket)
      socket.destroy()
      reject(new Error(`proxy answered ${response.statusCode}`))
    })
    request.on('timeout', () => request.destroy(new Error('proxy timed out')))
    request.on('error', reject)
    request.end()
  })
}

/** @param {import('node:net').Socket | undefined} socket @returns {Promise<boolean | null>} */
function handshake(socket) {
  return new Promise((resolve) => {
    // eslint-disable-next-line no-restricted-syntax
    const secure = tls.connect({ host: HOST, port: 443, servername: HOST, ...(socket ? { socket } : {}) })
    const done = (/** @type {boolean | null} */ value) => { secure.destroy(); socket?.destroy(); resolve(value) }
    secure.setTimeout(TIMEOUT_MS, () => done(false))
    secure.once('secureConnect', () => done(true))
    secure.once('error', (/** @type {NodeJS.ErrnoException} */ error) => done(/CERT|SIGNATURE/.test(error.code ?? '') ? null : false))
  })
}

/**
 * @param {Record<string, string | undefined>} [env]
 * @returns {Promise<boolean | null>}
 */
export async function chatgptReachable(env = process.env) {
  const configured = proxyFor(env)
  if (!configured) return handshake(undefined)
  let proxy
  try { proxy = new URL(configured) } catch { return null }
  if (proxy.protocol !== 'http:') return null
  try { return await handshake(await tunnel(proxy)) } catch { return false }
}

/**
 * The startup kind for a failed account read; `null` leaves the failure as it was.
 * @param {unknown} error
 * @param {() => Promise<boolean | null>} [probe]
 * @returns {Promise<'unreachable' | 'discovery-failed' | null>}
 */
export async function routingFailureKind(error, probe = chatgptReachable) {
  if (/** @type {{ message?: unknown } | null} */ (error)?.message !== 'workspace routing discovery failed') return null
  const reached = await probe()
  return reached === null ? null : reached ? 'discovery-failed' : 'unreachable'
}
