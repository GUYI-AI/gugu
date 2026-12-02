import { createClient } from '@supabase/supabase-js'
import { uuid } from './phone-agent-store.mjs'
import { AsyncLocalStorage } from 'node:async_hooks'
import { phoneRequestFailure, phoneRequestOperation } from './phone-agent-network.mjs'
import { anySignal } from '../../../packages/core/src/shared/anySignal.ts'
import { serverNow, withServerClock } from '../../../packages/core/src/shared/serverClock.ts'

export function jwtClaims(token) {
  try { return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')) } catch { throw new Error('owner access token is malformed') }
}
/** A session's `expires_at` is on this device's clock, like the WebView sessions it is handed to; a JWT's `exp` is on the backend's. */
const localExpiry = (claims) => Math.floor(Number(claims.exp) - (serverNow() - Date.now()) / 1000)
const permanentAuthCodes = new Set(['session_not_found', 'session_expired', 'refresh_token_not_found', 'refresh_token_already_used', 'user_not_found', 'user_banned'])
async function authHttpError(response, operation) {
  const body = await response.json().catch(() => ({}))
  const code = typeof body.error_code === 'string' ? body.error_code : typeof body.code === 'string' ? body.code : 'auth_failed'
  const message = typeof body.msg === 'string' ? body.msg : typeof body.message === 'string' ? body.message : typeof body.error_description === 'string' ? body.error_description : typeof body.error === 'string' ? body.error : `${operation}: HTTP ${response.status}`
  return Object.assign(new Error(message), { code, status: response.status, permanent: (response.status === 400 || response.status === 401) && permanentAuthCodes.has(code) })
}

function phoneCloudRoot(config) {
  const url = new URL(config.supabaseUrl)
  const local = config.allowLocalHttp === true && url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]', '10.0.2.2'].includes(url.hostname)
  if (!(url.protocol === 'https:' || local) || url.username || url.password || url.search || url.hash) throw new Error('Supabase URL must use HTTPS')
  return url.href.replace(/\/$/, '')
}

function phoneResponseFailure(response) {
  const failure = phoneRequestFailure(null, response.status)
  const retryAfter = response.headers.get('retry-after')
  if (retryAfter) {
    // An HTTP-date is on the backend's clock; `retryAt` is on this device's.
    const retryAt = /^\d+(?:\.\d+)?$/.test(retryAfter) ? Date.now() + Number(retryAfter) * 1_000 : Date.parse(retryAfter) - serverNow() + Date.now()
    if (Number.isFinite(retryAt) && retryAt > Date.now()) failure.retryAt = retryAt
  }
  return failure
}

function createPhoneRequestTransport(fetcher, onRequestFailure) {
  const preparing = new AsyncLocalStorage()
  const timedFetch = async (input, init = {}) => {
    const context = preparing.getStore()
    // Timers created during issuance (for example model renewal) outlive preparation.
    const scope = context?.active ? context : null
    const timeout = scope ? Math.max(1, Math.min(12_000, scope.deadline - Date.now())) : 30_000
    const signal = anySignal([init.signal, scope?.signal, AbortSignal.timeout(timeout)])
    const operation = phoneRequestOperation(input, init)
    try {
      signal.throwIfAborted()
      const response = await fetcher(input, { ...init, signal })
      if (!response.ok) {
        const failure = phoneResponseFailure(response)
        if (scope) scope.failure = failure
        onRequestFailure({ operation, phase: scope ? 'preparing' : 'runtime', ...failure })
      } else if (scope) {
        // fetch resolves at headers; a reset while reading JSON is also a request failure.
        await response.clone().arrayBuffer()
      }
      return response
    } catch (error) {
      const failure = phoneRequestFailure(error)
      if (scope) scope.failure = failure
      onRequestFailure({ operation, phase: scope ? 'preparing' : 'runtime', ...failure })
      // Preserve only safe facts through supabase-js's error conversion and the durable job error.
      throw Object.assign(new Error(`phone request ${operation}: ${failure.category === 'timeout' ? 'timeout' : failure.retryable ? 'fetch failed' : 'request failed'}`), failure)
    }
  }
  async function prepareRequest(action, scope) {
    const context = { ...scope, active: true }
    try { return await preparing.run(context, action) }
    catch (error) { throw context.failure ? Object.assign(new Error(`phone preparation request failed: ${context.failure.category}`), context.failure) : error }
    finally { context.active = false }
  }
  return { timedFetch, prepareRequest }
}

function createPhoneRefreshTimer(state, onSession, refresh) {
  const arm = () => {
    clearTimeout(state.refreshTimer)
    if (state.stopped || state.paused || !state.current) return
    const nextRefreshMs = Math.max(1_000, Number(state.current.expires_at) * 1_000 - Date.now() - 60_000)
    state.refreshTimer = setTimeout(attemptRefresh, nextRefreshMs)
  }
  const attemptRefresh = () => {
    void refresh().catch(async (error) => {
      if (state.stopped || state.paused) return
      await onSession(null, error)
      if (error.permanent) return
      state.refreshTimer = setTimeout(attemptRefresh, state.retryDelayMs)
      state.retryDelayMs = Math.min(60_000, state.retryDelayMs * 2)
    })
  }
  return arm
}

async function adoptPhoneOwnerSession(state, runtime, session, verified = false) {
  const { root, ownerId, timedFetch, headers, onSession, arm } = runtime
  const claims = jwtClaims(session.access_token)
  if (claims.sub !== ownerId) throw new Error('owner token does not belong to this phone host')
  // A delayed WebView configure must never put a rotated token back.
  if (!verified && state.current && Number(claims.iat ?? 0) < Number(jwtClaims(state.current.access_token).iat ?? 0)) return false
  if (!verified && state.current && claims.iat === jwtClaims(state.current.access_token).iat && session.access_token !== state.current.access_token) return false
  let user = session.user
  if (!verified || !user) {
    const response = await timedFetch(`${root}/auth/v1/user`, { headers: headers(session.access_token) })
    if (!response.ok) throw await authHttpError(response, 'owner authentication failed')
    user = await response.json()
    if (user.id !== ownerId) throw new Error('authenticated owner mismatch')
  }
  const expiresAt = session.expires_at ?? localExpiry(claims)
  state.current = { ...session, user, token_type: session.token_type ?? 'bearer', expires_at: expiresAt, expires_in: Math.max(0, Number(expiresAt) - Math.floor(Date.now() / 1000)) }
  state.terminalError = null
  await onSession(state.current)
  if (state.realtime) await state.realtime.setAuth(state.current.access_token)
  state.retryDelayMs = 1_000
  arm()
  return true
}

async function refreshPhoneOwner(state, runtime) {
  const { root, config, timedFetch, headers } = runtime
  if (state.refreshing) return state.refreshing
  if (state.terminalError) throw state.terminalError
  if (state.paused || state.stopped) throw new Error('phone host authentication is paused')
  if (!state.current?.refresh_token) throw new Error('phone host has no owner refresh token')
  state.refreshing = (async () => {
    const response = await timedFetch(`${root}/auth/v1/token?grant_type=refresh_token`, { method: 'POST', headers: headers(config.supabaseAnonKey), body: JSON.stringify({ refresh_token: state.current.refresh_token }) })
    if (!response.ok) {
      const error = await authHttpError(response, 'owner token refresh failed')
      if (error.permanent) { state.terminalError = error; clearTimeout(state.refreshTimer) }
      throw error
    }
    // @@@local-clock-expiry (as authBoundedFetch on desktop) — GoTrue's `expires_at` is the backend's clock; this
    // session is compared with this device's clock here and in the WebView, so derive it from `expires_in` at receipt.
    const { expires_at: _serverClock, ...next } = await response.json()
    if (Number.isFinite(Number(next.expires_in))) next.expires_at = Math.floor(Date.now() / 1000) + Number(next.expires_in)
    await adoptPhoneOwnerSession(state, runtime, next, true)
    return state.current
  })().finally(() => { state.refreshing = null })
  return state.refreshing
}

async function startPhoneOwner(state, runtime) {
  const { config, ownerId } = runtime
  const claims = jwtClaims(config.accessToken)
  if (claims.sub !== ownerId) throw new Error('owner token does not belong to this phone host')
  if (Number(claims.exp) * 1_000 <= serverNow()) {
    state.current = { access_token: config.accessToken, refresh_token: config.refreshToken, expires_at: localExpiry(claims) }
    await refreshPhoneOwner(state, runtime)
  } else {
    try { await adoptPhoneOwnerSession(state, runtime, { access_token: config.accessToken, refresh_token: config.refreshToken, expires_at: config.expiresAt }) }
    catch (error) {
      if (error.code !== 'bad_jwt') throw error
      state.current = { access_token: config.accessToken, refresh_token: config.refreshToken, expires_at: localExpiry(claims) }
      await refreshPhoneOwner(state, runtime)
    }
  }
  return state.current
}

async function signOutPhoneOwner(state, runtime, token) {
  const { root, timedFetch, headers, arm } = runtime
  clearTimeout(state.refreshTimer)
  await state.refreshing?.catch(() => undefined)
  // Refresh, if necessary, before freezing the authority for logout.
  if (!state.terminalError) await token()
  state.paused = true; clearTimeout(state.refreshTimer)
  const session = state.current
  try {
    const response = await timedFetch(`${root}/auth/v1/logout?scope=local`, { method: 'POST', headers: headers(session.access_token) })
    if (!response.ok && response.status !== 401) throw await authHttpError(response, '退出登录失败')
    return session
  } catch (error) { state.paused = false; arm(); throw error }
}

async function phoneOwnerToken(state, refresh) {
  if (state.stopped) throw new Error('phone host authentication stopped')
  if (state.terminalError) throw state.terminalError
  if (state.paused) throw new Error('phone host authentication is paused')
  if (!state.current) throw new Error('phone host owner is not authenticated')
  if (Number(state.current.expires_at) * 1_000 - Date.now() < 60_000) await refresh()
  return state.current.access_token
}

/** Node is the phone's sole refresh authority; data clients never own a GoTrue session. */
export function createPhoneAgentCloud(config, onSession, fetcherImpl = fetch, { onRequestFailure = () => undefined } = {}) {
  // Every answer from the backend tunes this runtime's `serverNow()` (`@@@server-clock`).
  const fetcher = withServerClock(fetcherImpl)
  const root = phoneCloudRoot(config)
  const ownerId = uuid(config.ownerId, 'ownerId')
  const state = {
    current: null,
    refreshing: null,
    stopped: false,
    refreshTimer: null,
    realtime: null,
    paused: false,
    retryDelayMs: 1_000,
    terminalError: null,
  }
  const { timedFetch, prepareRequest } = createPhoneRequestTransport(fetcher, onRequestFailure)
  const headers = (token) => ({ apikey: config.supabaseAnonKey, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' })

  const refresh = () => refreshPhoneOwner(state, runtime)
  const arm = createPhoneRefreshTimer(state, onSession, refresh)
  const runtime = { root, ownerId, config, timedFetch, headers, onSession, arm }
  const adopt = (session) => adoptPhoneOwnerSession(state, runtime, session)
  const token = () => phoneOwnerToken(state, refresh)
  // supabase-js asks for an initial realtime token in its constructor, before start() verifies
  // the owner. No data request or channel is opened until start() has succeeded.
  const client = createClient(root, config.supabaseAnonKey, { accessToken: async () => state.current ? token() : null, global: { fetch: timedFetch } })
  state.realtime = client.realtime
  const identity = client.schema('identity')
  const chat = client.schema('chat')
  const rpc = async (schema, name, args) => {
    const { data, error } = await (schema === 'identity' ? identity : chat).rpc(name, args)
    if (error) throw new Error(`${name}: ${error.message}`)
    return data
  }
  return {
    root, client, identity, chat, rpc, token,
    prepareRequest,
    attachmentEndpoint: async () => ({ supabaseUrl: root, anonKey: config.supabaseAnonKey, token: await token(), fetch: timedFetch, signedParts: true }),
    start: () => startPhoneOwner(state, runtime),
    async configure(next) {
      if (next.ownerId !== ownerId || next.supabaseUrl.replace(/\/$/, '') !== root) throw new Error('phone host configure cannot change account or endpoint')
      await state.refreshing?.catch(() => undefined)
      if (next.accessToken !== state.current?.access_token) await adopt({ access_token: next.accessToken, refresh_token: next.refreshToken, expires_at: next.expiresAt })
    },
    async session(refreshToken) {
      // A request holding a retired token receives the latest session instead of rotating the retired one.
      if (refreshToken && refreshToken === state.current?.refresh_token) await refresh()
      else await token()
      return state.current
    },
    signOut: () => signOutPhoneOwner(state, runtime, token),
    async modelAccess(body) {
      const response = await timedFetch(`${root}/functions/v1/model-access`, { method: 'POST', headers: headers(await token()), body: JSON.stringify(body) })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw Object.assign(new Error(typeof data.error === 'string' ? data.error : `model access HTTP ${response.status}`), { code: data.reason ?? 'model_access_failed', status: response.status })
      return data
    },
    async close() { state.stopped = true; clearTimeout(state.refreshTimer); await state.refreshing?.catch(() => undefined); await client.removeAllChannels(); client.realtime.disconnect() },
  }
}
