import { currentAuthSessionSignal } from '../authSessionLoss'
import { chatSendTimings, startSendAttempt, type ChatSendTiming } from '../chatSendTiming'
import { anySignal } from '@gugu/core/shared/anySignal'
import { egress } from '@gugu/core/shared/egress'
import { observeLoginOtpFetch } from '../loginOtpTransport'
import { getSupabaseUrl } from '@gugu/core/cloud/config'
import { link } from '../connection/link'

// @@@clock-skew-guard-removed (#4935, owner 2026-09-04) — 这里曾有 #2755 的时钟偏移守卫:拿「响应被处理的时刻」减
// 响应头 Date,两次一致就整屏锁死并指控用户电脑。它把页面挂起(合盖/App Nap/后台冻结)期间在路上的响应
// 读成「本地钟快了」,三边钟全准也锁(owner 撞到「快约 66 分钟」= 页面挂起了 66 分钟)。owner 定性为过度防御,
// 整套删除:钟真错时由登录/续期失败自己说话。❌ 别再加回任何「按响应时间判钟」的整屏闸。
const AUTH_NETWORK_TIMEOUT_MS = 15_000
// 共享测试库 pg_stat_statements(09-17 起 2823 万次 authenticated 调用):PostgREST 语句服务端最长 7.9s(sync_since),
// 均值都在 250ms 以内。30s = 最慢那条的近 4 倍,留给弱网传输;再长就只可能是连接已经死了。
export const REST_NETWORK_TIMEOUT_MS = 30_000

// @@@auth-teardown-boundary (#2187) — 渲染层通向云端的数据面请求(主客户端与 schema-scoped clients 的
// REST/storage)生命周期以 auth generation 为界。边界 = auth-session AbortSignal(会话存续期武装;用户点
// 退出或会话丢失即 abort;下一个会话换新 signal)。每个请求绑定发起时刻的当前 signal:在途请求在边界处
// 就地中止,边界后旧 generation 的晚发请求在发出前即被拒——而不是静默回落 anon key(后者曾表现为
// teardown 期对 chat_members/identity.users 的 REST 401 burst)。新登录换新 signal,新 generation 不受影响。
// 唯一豁免:/auth/v1(GoTrue)。auth 面是边界自身的控制通道——登出 POST 发生在边界形成之后,重新登录
// 发生在下一个 generation 建立之前,二者都必须跨代可达;数据面(/rest/v1、/storage/v1)才受边界约束。
const requestUrl = (input: RequestInfo | URL): string =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
function requestPath(input: RequestInfo | URL): string {
  try {
    return new URL(requestUrl(input)).pathname
  } catch {
    return ''
  }
}

/** Tells the link what becomes of a request to our backend: an answer (any status), or none. One given up says nothing. */
function reportToLink(input: RequestInfo | URL, signals: ReadonlyArray<AbortSignal | null | undefined>) {
  if (new URL(requestUrl(input)).origin !== new URL(getSupabaseUrl()).origin) return { answered: (_response: Response) => {}, failed: () => {} }
  const said = link.request()
  return {
    answered: (response: Response) => said(response.ok ? 'served' : 'answered'),
    failed: () => { if (!signals.some(signal => signal?.aborted && signal.reason?.name !== 'TimeoutError')) said('failed') },
  }
}

function sendTiming(path: string, init?: RequestInit): ChatSendTiming | undefined {
  if (path !== '/rest/v1/rpc/send_message_with_overlays' || typeof init?.body !== 'string') return
  try { return chatSendTimings.get(JSON.parse(init.body).p_message_id) }
  catch { return undefined } // Diagnostics must not change request validation.
}

// Missing or CORS-hidden fields stay unknown. Do not retain headers or log their raw values.
function latency(response: Response, key: string): number | undefined {
  const raw = response.headers.get(key)
  return raw && /^[0-9]{1,6}$/.test(raw) ? Number(raw) : undefined
}

async function fetchWithSignals(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  signals: ReadonlyArray<AbortSignal | null | undefined>,
  next: typeof globalThis.fetch,
  timing?: ChatSendTiming,
): Promise<Response> {
  const attempt = timing && startSendAttempt(timing)
  // PostgREST reads the finite body after fetch resolves; keep that read inside the same deadline and signal cleanup.
  const toLink = reportToLink(input, signals)
  return next(input, { ...init, signal: anySignal(signals) }).then((response) => {
    if (attempt) {
      attempt.headers = performance.now()
      attempt.upstreamMs = latency(response, 'x-kong-upstream-latency')
      attempt.proxyMs = latency(response, 'x-kong-proxy-latency')
    }
    toLink.answered(response)
    if (!requestPath(input).startsWith('/rest/v1/') || !response.body) return response
    return response.clone().arrayBuffer().then(() => {
      if (attempt) attempt.drained = performance.now()
      return response
    })
  }, (error: unknown) => {
    toLink.failed()
    throw error
  })
}

// The sign-in's one owner (the session coordinator) is asked twice about a data request that carries a **user** pass;
// a guest key (anon) is no business of it. It is registered, not imported: it is built after supabase.ts.
//   - @@@credential-first: before it goes. A pass being renewed, or known expired, waits for that renewal (a failed
//     turn's retry too) and the request goes with the new one: nothing is sent to be refused (SPEC 2.2「凭证有效(过期先换)
//     → 读」). The wait is the request's own: its caller and its session end it, and it is 30 s at the most.
//   - @@@rejected-token-recovery (#6338): after a refusal all the same (the server no longer takes it: a new signing key,
//     revoked early), it is renewed on the same single flight and the request sent again with the new pass, once.
type AccessTokenOwner = {
  /** The pass to send with, once there is one; null: its sign-in is over. `gaveUp`: nobody waits any longer. */
  usable: (sent: string, gaveUp: AbortSignal) => Promise<string | null>
  /** A new pass for the refused one; null: none for it. Without `gaveUp` nobody waits: what one turn gives. */
  rejected: (rejected: string, gaveUp?: AbortSignal) => Promise<string | null>
}
let accessTokenOwner: AccessTokenOwner | null = null
export function setAccessTokenOwner(owner: AccessTokenOwner | null): void {
  accessTokenOwner = owner
}
const withBearer = (init: RequestInit | undefined, token: string): RequestInit => {
  const headers = new Headers(init?.headers)
  headers.set('Authorization', `Bearer ${token}`)
  return { ...init, headers }
}

function bearerOf(headers: HeadersInit | undefined): string | null {
  const value = new Headers(headers).get('Authorization')
  return value?.startsWith('Bearer ') ? value.slice('Bearer '.length) : null
}

function isUserAccessToken(token: string): boolean {
  try {
    const payload = token.split('.')[1]
    if (!payload) return false
    const json = atob(payload.replace(/-/g, '+').replace(/_/g, '/'))
    return (JSON.parse(json) as { role?: unknown }).role === 'authenticated'
  } catch {
    return false
  }
}

// PostgREST / edge functions 用 401 说「这张证不认」;storage 用 400/403 + 描述 JWT 的正文。
async function isRejectedTokenResponse(input: RequestInfo | URL, response: Response): Promise<boolean> {
  if (response.status === 401) return true
  if (response.status !== 400 && response.status !== 403) return false
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (!new URL(url).pathname.startsWith('/storage/v1/')) return false
  const body = await response.clone().text().catch(() => '')
  return /jwt|signature|token/i.test(body)
}

// @@@local-clock-expiry — GoTrue stamps a session's `expires_at` with the server clock, and everything on this machine
// (auth-js's refresh margin, the coordinator's refresh schedule, the "can't reach the server" banner) compares it with
// the local clock. On a PC whose clock is off by more than the token lifetime, every freshly issued token already looks
// expired: the banner shows while sends still succeed, the coordinator re-refreshes every second, and a restart reuses a
// refresh token and logs the user out. Drop the server stamp at the transport edge so auth-js derives `expires_at`
// from `expires_in` at receipt (auth-js lib/fetch.ts `_sessionResponse`): one clock, the local one, end to end.
async function withLocalClockExpiry(response: Response): Promise<Response> {
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) return response
  const body: unknown = await response.clone().json()
  if (!body || typeof body !== 'object' || !('access_token' in body) || !('expires_in' in body) || !('expires_at' in body)) return response
  const { expires_at: _serverClock, ...localized } = body as Record<string, unknown>
  const headers = new Headers(response.headers)
  headers.delete('content-length')
  headers.delete('content-encoding')
  return new Response(JSON.stringify(localized), { status: response.status, statusText: response.statusText, headers })
}

/** End this read's wait without cancelling the coordinator's shared refresh. */
async function waitForRecovery(recovery: Promise<string | null>, signal: AbortSignal): Promise<string | null> {
  let onAbort: () => void = () => {}
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(signal.reason)
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
  })
  try {
    const token = await Promise.race([recovery, aborted])
    // @@@abort-order - a browser runs a signal's listeners one at a time with microtasks between them, so the
    // coordinator's earlier one may answer null before `aborted` rejects. An answer after the abort is no answer.
    signal.throwIfAborted()
    return token
  } finally { signal.removeEventListener('abort', onAbort) }
}

export async function authBoundedFetch(input: RequestInfo | URL, init?: RequestInit, transport: typeof globalThis.fetch = egress.fetch,
  dispatch: 'normal' | 'once' = 'normal'): Promise<Response> {
  const path = requestPath(input)
  if (path.startsWith('/auth/v1/')) return authServiceFetch(input, init, transport)
  const boundary = currentAuthSessionSignal()
  const callerSignal = init?.signal && init.signal !== boundary ? init.signal : null
  // @@@rest-deadline — PostgREST 请求都是有界读写,连接悄悄断了(手机切后台/换网)就永远等不到回包:
  // 修订派发等这一批的 listener 全部结算,一个挂住就冻住整条实时投递;历史窗口的 loading 也一直不清,
  // 点「N 条新消息」、往下翻、退出再进全都不动(岳 10-08)。超时让它变成响亮的失败,交给调用方已有的重试
  // (修订派发按 consumer 退避,历史窗口清 loading)。读写都是约 30s 失败:超时不再让 postgrest-js 自带的
  // 读重试(1/2/4s 退避 3 次)再叠三个 30s,见 restDeadlineError。storage 上传下载可以合法地很久,不在此列。
  const deadline = path.startsWith('/rest/v1/') ? AbortSignal.timeout(REST_NETWORK_TIMEOUT_MS) : null
  const timing = sendTiming(path, init)
  if (timing) timing.entered ??= performance.now()
  const send = (requestInit: RequestInit | undefined, sessionBoundary: AbortSignal) =>
    fetchWithSignals(input, requestInit, [callerSignal, sessionBoundary, deadline], transport, timing)
      // 按「哪个 signal 触发了」认超时,不按 fetch 抛出的错误对象认:WebView <116 的 fetch 不管 signal.reason,
      // 一律抛「The user aborted a request.」的 AbortError(mac1 WebView 113 实测),超时会被当成生命周期取消悄悄吞掉。
      .catch((error: unknown) => {
        throw deadline?.aborted && !sessionBoundary.aborted && !callerSignal?.aborted ? restDeadlineError() : error
      })
  const carried = bearerOf(init?.headers)
  const owner = ownerOf(input, carried)
  // The renewal is waited for within this request's own signals; the session ended meanwhile ends it too. Every kind of
  // request waits 30 s at the most: a REST one within its own deadline; a file or function one for the wait alone (its
  // transfer is not bounded here).
  const waitFor = (renewal: (gaveUp: AbortSignal) => Promise<string | null>) => {
    const limit = deadline ?? AbortSignal.timeout(REST_NETWORK_TIMEOUT_MS)
    const gaveUp = anySignal([callerSignal, boundary, limit])
    return waitForRecovery(renewal(gaveUp), gaveUp)
      .then((token) => { if (boundary.aborted) throw sessionEnded(); return token },
        (error: unknown) => { throw limit.aborted && !boundary.aborted && !callerSignal?.aborted ? restDeadlineError() : error })
  }
  const sent = owner ? await waitFor(gaveUp => owner.usable(carried!, gaveUp)) : carried
  if (owner && !sent) throw sessionEnded()
  if (sent !== carried) init = withBearer(init, sent!)
  // PostgREST wakes an aborted backoff and calls fetch once more; a caller may also give up while the pass is renewed.
  // Stop here, after the wait and right before dispatch, not just inside egress.
  callerSignal?.throwIfAborted()
  const response = await send(dispatch === 'once' ? { ...init, redirect: 'error' } : init, boundary)

  if (!owner || !sent || !(await isRejectedTokenResponse(input, response))) return response
  // A command acknowledgement can be lost after commit. This opt-in path may
  // renew credentials for later reads, but it never dispatches that body again.
  if (dispatch === 'once') return renewingLater(owner, sent, boundary, response)
  const renewing = timing && performance.now()
  const next = await waitFor(gaveUp => owner.rejected(sent, gaveUp))
  if (timing && renewing !== undefined) timing.renewedMs = Math.round(performance.now() - renewing)
  // 重发绑此刻的边界(同一个人换证不重建边界,#7408,这里就是原来那个;换了人的证上面已经拒了)。
  return !next || next === sent ? response : send(withBearer(init, next), currentAuthSessionSignal())
}

/** The sign-in service: the boundary's own control channel, crossing generations (no session boundary, its own deadline). */
function authServiceFetch(input: RequestInfo | URL, init: RequestInit | undefined, transport: typeof globalThis.fetch): Promise<Response> {
  const timeout = AbortSignal.timeout(AUTH_NETWORK_TIMEOUT_MS)
  return observeLoginOtpFetch(input, init, () =>
    fetchWithSignals(input, init, [init?.signal, timeout], transport).catch((error: unknown) => {
      throw timeout.aborted && !init?.signal?.aborted
        ? Object.assign(new Error('Auth request timed out'), { name: 'TimeoutError' }) : error
    }).then(withLocalClockExpiry))
}
/** Whose business the pass a request carries is: the sign-in's owner for a user's pass, nobody's for a guest key. */
function ownerOf(input: RequestInfo | URL, carried: string | null): AccessTokenOwner | null {
  return carried && isUserAccessToken(carried) && !(input instanceof Request) ? accessTokenOwner : null
}

/** A refused command is never sent again: the pass is renewed for what comes after it, and its refusal is its answer. */
function renewingLater(owner: AccessTokenOwner, sent: string, boundary: AbortSignal, response: Response): Response {
  if (!boundary.aborted) void owner.rejected(sent).catch(() => {})
  return response
}
// 换证期间会话没了(永久错误转登录页、登出):这条请求属于已结束的那一代,按边界的生命周期取消收场,
// ❌ 不把 401 当数据失败交给登录页去报错(#7172)。
const sessionEnded = () => new DOMException('Auth session ended during token recovery', 'AbortError')

// 渲染层的 postgrest-js 自带重试已关(withoutLibraryRetry),重试只在上层那一个钟。code 仍是 ABORT_ERR:没套 withoutLibraryRetry 的
// PostgrestClient(2.103)对它也直接抛出、不重试 —— 升级 postgrest-js 时先看这条,
// restRequestDeadline.test.ts 用真的 PostgrestClient 钉着它。name 是 TimeoutError:不是生命周期取消,照样响亮失败。
function restDeadlineError(): Error {
  return Object.assign(new Error(`REST request timed out after ${REST_NETWORK_TIMEOUT_MS} ms`), { name: 'TimeoutError', code: 'ABORT_ERR' })
}

// 预期的生命周期取消(上面的边界,或调用方自己的 .abortSignal)不是数据失败——消费方据此安静收场,
// 不落 console.error / 不置 error 态。PostgREST-js 把被中止的 fetch 包成 `{ message: 'AbortError: …' }`,
// 产品链路再 `throw new Error(error.message)`,所以除 DOMException 外还要认包装后的 message 形状。
// 只匹配 abort 形状:会话仍有效时的真实失败(401/5xx/网络错)不在此列,照常 fail loud。
export function isLifecycleCancellation(error: unknown): boolean {
  if (error instanceof DOMException && error.name === 'AbortError') return true
  return error instanceof Error && (error.name === 'AbortError' || error.message.startsWith('AbortError'))
}
