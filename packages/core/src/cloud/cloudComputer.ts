/**
 * #7199 云电脑:平台替用户开、替用户托管的一台机器,里面跑的就是咕咕 server(规定草稿 cloud-computer)。
 * 在咕咕里它就是设备列表与「在哪跑」里的一台 server;开、睡、醒、删由服务端的「云电脑管家」负责,这里是它的客户端。
 *
 * 管家接口(base 见 `cloudComputerBaseUrl`;鉴权 = 用户自己的 JWT):
 *  · GET    /state      → { state, machineId?, generation?, deviceId?, error?, since?, plan?, progress?, stopsAt?, archivedAt? }
 *  · GET    /usage      → { hours } 这一期醒着的时长
 *  · POST   /provision  `{ machine: { plan } }` → 交付买来的那台;没交付成的 = 接着装,被云服务商收回的 = 免费换一台,删掉而还没到期的 = 免费重开
 *  · POST   /wake       → 202(可带 `{ purpose: 'move_out' }`:搬回本机那一次,有家就放行,绕过套餐 / 积分、不计费)
 *  · POST   /sleep      → 202
 *  · DELETE /           带确认时的 { machineId, generation }。目标变化、结果未确认或超时后重读状态，不自动重试删除。
 * 出错的响应体是 { error: <码>, message: <给人看的一句> };免费档 403 plan_required,积分用完 403 credits_exhausted,
 * 会员到期 403 membership_expired(管家从不因到期删 / 关机器,只拦唤醒);
 * 云端函数部署了、还没配管家 = 503 not_open(环境未配置可选云电脑服务,客户端整块不显示)。
 *
 * 不碰 node / electron:渲染层(设置 → 设备、「在哪跑」)和主进程(agent 的 session_* 跨机器)共用这一份。
 */
import { trimmedLabel as text } from './trimmed-label';
import { serverNow } from '../shared/serverClock'
import { egress } from '../shared/egress'
import type { CloudComputerPresence } from '../shared/types/deviceHost'
import { anySignal } from '../shared/anySignal'

export type { CloudComputerPresence }

export type CloudComputerState = 'none' | 'provisioning' | 'asleep' | 'waking' | 'awake' | 'error'

const STATES: readonly CloudComputerState[] = ['none', 'provisioning', 'asleep', 'waking', 'awake', 'error']

export type CloudComputerDeleteTarget = Readonly<{ machineId: string; generation: string }>

export type CloudComputerSnapshot = {
  /** Keep this pair from the snapshot the user confirmed. A device id alone can outlive its machine. */
  deleteTarget?: CloudComputerDeleteTarget
  state: CloudComputerState
  /** 它在设备列表里是哪一行(开通后 server 登上账号才有)。认云电脑只靠它,❌ 按名字 / 平台猜。 */
  deviceId: string | null
  /** state = error 时管家给的、给人看的一句原因。 */
  error: string | null
  /** state = error 时管家给的原因词(CloudComputerServiceReason);老管家不给 = null。 */
  reason?: string | null
  /** 进入这个状态的时刻(ISO)。 */
  since: string | null
  /** 开通中、且是把一位已有的助理接过来(搬家),不是新建 —— 界面据此说「正在搬家」而不是「正在开通」。不带 = 不是。 */
  adopting?: boolean
  /** 搬家时是从哪台机器来的(设备 id);管家没给 = null。 */
  adoptingFrom?: string | null
  /** 买来的那台是哪种配置;个人助理住的那台没有。有它,这台就是一台给人用的机器。 */
  plan?: string | null
  /** 还没交付时走到哪一步。 */
  progress?: CloudComputerProgress | null
  /** 唤醒中、机器已经恢复、管家在检查它上面的服务时 = 'service'。 */
  wakeStep?: 'service' | null
  /** 醒着、但到这一刻就要停了(到期、积分用完)。 */
  stopsAt?: string | null
  /** 被云服务商收回的那台:文件最后一次存下来的时刻;没有 = 没存下来。 */
  archivedAt?: string | null
}

/** 唤醒等待屏上的三步,按先后。 */
export const CLOUD_WAKE_STEPS = ['machine', 'service', 'connect'] as const

/** 唤醒此刻走到哪一步:管家还没说醒 = 恢复机器 / 检查服务;说醒了、人还在等 = 连接它上面的 server。 */
export function cloudWakeStep(snapshot: CloudComputerSnapshot | null): (typeof CLOUD_WAKE_STEPS)[number] {
  if (snapshot?.state === 'awake') return 'connect'
  return snapshot?.wakeStep ?? 'machine'
}

const PROGRESS_STEPS = ['machine', 'install', 'sign_in', 'connect'] as const
export type CloudComputerProgress = {
  step: (typeof PROGRESS_STEPS)[number]
  /** 装咕咕那一步传安装包传了百分之几。 */
  percent: number | null
  /** 这一步是又来一次。 */
  again: boolean
}

/** 这一期醒着的时长,小时。 */
export type CloudComputerUsage = {
  includedHours: number
  usedHours: number
  remainingHours: number
  overageHours: number
  overageCredits: number
}

/**
 * 管家那一侧的码:plan_required = 免费档不能开;credits_exhausted = 积分用完、醒不来;already_exists / busy / not_found /
 * unauthorized / internal 照约定;请求没回来 = network;别的原样带回(体不是约定形状时记 `http_<状态>`)。
 */
type CloudComputerErrorCode = string

export class CloudComputerError extends Error {
  constructor(
    /** HTTP 状态;请求没发出去 / 没回来 = 0。 */
    readonly status: number,
    readonly code: CloudComputerErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'CloudComputerError'
  }
}

/**
 * 管家地址:开发实例用 `GUGU_CLOUD_COMPUTER_URL` 覆盖,否则是这套库的 `/functions/v1/cloud-computer`。
 * 两个都拿不到 = null,调用方据此不显示这个功能 —— ❌ 写兜底地址。
 */
export function cloudComputerBaseUrl(input: { enabled: boolean; override?: string | null; supabaseUrl?: string | null }): string | null {
  if (!input.enabled) return null
  const override = input.override?.trim()
  if (override) return override.replace(/\/+$/, '')
  const supabaseUrl = input.supabaseUrl?.trim()
  if (supabaseUrl) return `${supabaseUrl.replace(/\/+$/, '')}/functions/v1/cloud-computer`
  return null
}

function deleteTargetOf(record: Record<string, unknown>): CloudComputerDeleteTarget | undefined {
  const { machineId, generation } = record
  if (typeof machineId !== 'string' || !machineId.trim() || typeof generation !== 'string' || !generation.trim()) return undefined
  return { machineId, generation }
}

/** GET /state 的应答 → 快照;形状不对就抛(❌ 当成「没有云电脑」)。 */
function parseCloudComputerSnapshot(value: unknown): CloudComputerSnapshot {
  if (!value || typeof value !== 'object') throw new CloudComputerError(200, 'bad_response', 'cloud-computer /state returned a non-object')
  const record = value as Record<string, unknown>
  const state = record.state
  if (typeof state !== 'string' || !(STATES as readonly string[]).includes(state)) {
    throw new CloudComputerError(200, 'bad_response', `cloud-computer /state returned an unknown state: ${JSON.stringify(state)}`)
  }
  return {
    state: state as CloudComputerState,
    deleteTarget: state === 'none' ? undefined : deleteTargetOf(record),
    deviceId: text(record.deviceId),
    error: text(record.error),
    reason: text(record.reason),
    since: text(record.since),
    adopting: record.adopting === true,
    adoptingFrom: text(record.adopting_from),
    plan: text(record.plan),
    progress: parseProgress(record.progress),
    wakeStep: record.wakeStep === 'service' ? 'service' : null,
    stopsAt: text(record.stopsAt),
    archivedAt: text(record.archivedAt),
  }
}

function parseProgress(value: unknown): CloudComputerProgress | null {
  if (value === undefined || value === null) return null
  const record = value as Record<string, unknown>
  const step = PROGRESS_STEPS.find((name) => name === record.step)
  if (!step) throw new CloudComputerError(200, 'bad_response', `cloud-computer /state returned an unknown step: ${JSON.stringify(record.step)}`)
  return { step, percent: typeof record.percent === 'number' ? record.percent : null, again: record.again === true }
}

/** GET /usage 的应答;管家不记账(自建)= null。 */
function parseCloudComputerUsage(value: unknown): CloudComputerUsage | null {
  const hours = (value as { hours?: unknown } | null)?.hours
  if (hours === null) return null
  const record = (hours ?? {}) as Record<string, unknown>
  const number = (name: keyof CloudComputerUsage): number => {
    const found = record[name]
    if (typeof found !== 'number' || !Number.isFinite(found)) throw new CloudComputerError(200, 'bad_response', `cloud-computer /usage returned no ${name}`)
    return found
  }
  return {
    includedHours: number('includedHours'),
    usedHours: number('usedHours'),
    remainingHours: number('remainingHours'),
    overageHours: number('overageHours'),
    overageCredits: number('overageCredits'),
  }
}

/** 非 2xx 的应答 → 带码的错误;体不是约定的形状时,码记成 `http_<状态>`,原文进 message。 */
export function cloudComputerErrorFromResponse(status: number, body: string): CloudComputerError {
  let code: string | null = null
  let message: string | null = null
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>
    code = text(parsed?.error)
    message = text(parsed?.message)
  } catch {
    // 不是 JSON:下面用原文
  }
  return new CloudComputerError(status, code ?? `http_${status}`, message ?? (body.trim() || `HTTP ${status}`))
}

/** 叫醒的缘由:搬回本机那一次管家有家就放行(不看套餐 / 积分、不计费);平时叫醒不带。 */
export type CloudComputerWakeInput = { purpose?: 'move_out' }

export type CloudComputerClient = {
  matchVersion?(deviceId: string, start: boolean, signal?: AbortSignal): Promise<CloudVersionMatchState>
  state(signal?: AbortSignal): Promise<CloudComputerSnapshot>
  wake(input?: CloudComputerWakeInput, signal?: AbortSignal): Promise<void>
  usage(signal?: AbortSignal): Promise<CloudComputerUsage | null>
  provision(plan: string): Promise<void>
  sleep(): Promise<void>
  remove(target: CloudComputerDeleteTarget): Promise<void>
}

export type CloudVersionMatchState = { status: 'idle' } | { status: 'updating' | 'ready'; version: string } | { status: 'failed'; version?: string; error: string }

// Most operations return immediately (e.g. wake returns 202). Deletion waits
// for pause, settlement and retirement, up to the Edge response deadline.
const CLOUD_COMPUTER_REQUEST_TIMEOUT_MS = 20_000
const CLOUD_COMPUTER_DELETE_TIMEOUT_MS = 60_000

type CloudRequestOptions = {
  accessToken: () => Promise<string>
  anonKey?: string | null
  fetch?: typeof globalThis.fetch
  requestTimeoutMs?: number
}

/** One signed request to a control-plane service; `what` names it in the errors. */
export function createCloudRequest(options: CloudRequestOptions) {
  // This client owns a total operation deadline, including the response body.
  const doFetch = options.fetch ?? ((input: string | URL | Request, init?: RequestInit) => egress.fetch(input, { ...init, timeoutMs: 0 }))
  const timeoutMs = options.requestTimeoutMs ?? CLOUD_COMPUTER_REQUEST_TIMEOUT_MS
  return async (what: string, method: 'GET' | 'POST' | 'DELETE', url: string, body?: unknown, signal?: AbortSignal): Promise<{ status: number; raw: string }> => {
    const headers: Record<string, string> = { Authorization: `Bearer ${await options.accessToken()}` }
    if (options.anonKey) headers.apikey = options.anonKey
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    const timeout = AbortSignal.timeout(timeoutMs)
    let response: Response
    let raw: string
    try {
      response = await doFetch(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: anySignal([signal, timeout]),
      })
      raw = await response.text()
    } catch (error) {
      if (signal?.aborted) throw error
      if (timeout.aborted) throw new CloudComputerError(0, 'network', `${what} got no answer within ${Math.round(timeoutMs / 1000)} s`)
      throw new CloudComputerError(0, 'network', error instanceof Error ? error.message : String(error))
    }
    if (!response.ok) throw cloudComputerErrorFromResponse(response.status, raw)
    return { status: response.status, raw }
  }
}

export function createCloudComputerClient(options: {
  baseUrl: string
  /** 此刻登着的用户的 JWT;没登录就抛。 */
  accessToken: () => Promise<string>
  /** anon key(公开值):经 Supabase 网关时要带,与 supabase-js 调云端函数一致。 */
  anonKey?: string | null
  fetch?: typeof globalThis.fetch
  requestTimeoutMs?: number
  /** When a view owns the state, refresh through it so the same read updates the display. */
  rereadState?: () => Promise<CloudComputerSnapshot | null>
}): CloudComputerClient {
  const send = createCloudRequest(options)
  const sendDelete = createCloudRequest({ ...options, requestTimeoutMs: options.requestTimeoutMs ?? CLOUD_COMPUTER_DELETE_TIMEOUT_MS })
  const request = async (method: 'GET' | 'POST', path: string, body?: unknown, signal?: AbortSignal): Promise<string> =>
    (await send(`cloud-computer ${method} ${path}`, method, `${options.baseUrl}${path}`, body, signal)).raw
  const parseResponse = (raw: string, path: '/state' | '/usage' | '/version-match'): unknown => {
    try {
      return JSON.parse(raw)
    } catch {
      throw new CloudComputerError(200, 'bad_response', `cloud-computer ${path} returned non-JSON: ${raw.slice(0, 200)}`)
    }
  }
  const state = async (signal?: AbortSignal) => parseCloudComputerSnapshot(parseResponse(await request('GET', '/state', undefined, signal), '/state'))
  const reread = options.rereadState ?? state
  return {
    async matchVersion(deviceId, start, signal) {
      const raw = await request(start ? 'POST' : 'GET', start ? '/version-match' : `/version-match?${new URLSearchParams({ deviceId })}`,
        start ? { deviceId } : undefined, signal)
      const state = parseResponse(raw, '/version-match') as CloudVersionMatchState
      if (!state || !['idle', 'updating', 'ready', 'failed'].includes(state.status)
        || ((state.status === 'updating' || state.status === 'ready') && typeof state.version !== 'string')
        || (state.status === 'failed' && typeof state.error !== 'string')) throw new CloudComputerError(200, 'bad_response', '云端咕咕没有返回有效的升级状态')
      return state
    },
    state,
    async wake(input, signal) {
      await request('POST', '/wake', input?.purpose ? { purpose: input.purpose } : {}, signal)
    },
    async usage(signal) {
      return parseCloudComputerUsage(parseResponse(await request('GET', '/usage', undefined, signal), '/usage'))
    },
    async provision(plan) {
      await request('POST', '/provision', { machine: { plan } })
    },
    async sleep() {
      await request('POST', '/sleep', {})
    },
    async remove(target) {
      const confirmed = target && deleteTargetOf(target)
      if (!confirmed) throw new CloudComputerError(0, 'bad_request', 'Cloud computer deletion requires a confirmed machine and generation')
      try {
        await sendDelete('cloud-computer DELETE /', 'DELETE', `${options.baseUrl}/`, confirmed)
      } catch (error) {
        if (!(error instanceof CloudComputerError)) throw error
        if (error.status === 409 && error.code === 'target_changed') {
          await reread()
          throw error
        }
        // The Edge returns 502 when its wait ends. The manager may still be
        // finishing the original request. Only a fresh 'none' confirms removal.
        const unconfirmed = error.status === 503 && error.code === 'delete_unconfirmed'
        const lostReply = error.status === 0 && error.code === 'network' || error.status === 502 || error.status === 504
        if (!unconfirmed && !lostReply) throw error
        let latest: CloudComputerSnapshot | null
        try { latest = await reread() } catch {
          throw new CloudComputerError(error.status, 'delete_unconfirmed', '暂时读不到云电脑状态，请刷新确认删除结果')
        }
        if (latest?.state !== 'none') throw new CloudComputerError(error.status, 'delete_unconfirmed', '云电脑删除结果尚未确认，请稍后刷新状态')
      }
    },
  }
}

/**
 * 这台设备是不是云电脑、此刻是什么样子;不是 = null。
 * 管家说睡了而库里的租约还没过期(心跳租约 2 分钟)时,以管家为准 —— 那台沙盒已经删了。
 */
export function cloudComputerPresence(
  device: { device_id: string; is_online: boolean },
  snapshot: CloudComputerSnapshot | null,
  now: number = serverNow(),
): CloudComputerPresence | null {
  if (!snapshot?.deviceId || snapshot.deviceId !== device.device_id) return null
  switch (snapshot.state) {
    case 'asleep':
      return 'asleep'
    case 'waking':
      return 'waking'
    case 'awake':
      if (device.is_online) return 'awake'
      // 管家说醒了、它的 server 过了叫醒的时限还没上线:照库里的离线说(❌ 一直「正在唤醒」)。
      return cloudComputerOverdue(snapshot, now) ? null : 'waking'
    case 'provisioning':
    case 'error':
      // 开通中 / 出错:没有「休眠中会自己醒」这回事,照设备行本来的在线与否说;出错的原因在云电脑那一块上说。
      return null
    case 'none':
      return null
  }
}

/**
 * 发命令 / 开会话之前:这台是不是一台要先叫醒的云电脑。睡着、正在醒都要先调 /wake(正在醒时再调一次无害),
 * 然后照常发出去 —— 命令进队列等它醒来领,管家也会因为这条待领的命令叫醒它。
 */
function cloudComputerNeedsWake(presence: CloudComputerPresence | null): boolean {
  return presence === 'asleep' || presence === 'waking'
}

/**
 * 这台机器此刻接不接活:在线,或是睡着 / 正在醒的云电脑(先叫醒再发)。各端「对离线机器直接拒绝」的检查一律用它,
 * ❌ 只看 is_online —— 云电脑休眠中 ≠ 离线(规定草稿 cloud-computer「休眠与唤醒」)。
 */
export function deviceAcceptsWork(device: { is_online: boolean; cloud_computer?: CloudComputerPresence }): boolean {
  return device.is_online || cloudComputerNeedsWake(device.cloud_computer ?? null)
}

/** 叫醒云电脑没成:refused = 管家拒绝(积分用完等,`code` 是管家的码)/ failed = 管家报错 / timeout = 等满了还没上线。 */
export class CloudComputerWakeError extends Error {
  constructor(
    readonly reason: 'refused' | 'failed' | 'timeout',
    message: string,
    readonly code: string | null = null,
  ) {
    super(message)
    this.name = 'CloudComputerWakeError'
  }
}

/** 等它醒、并在库里上线,最多等多久(开机约 5 秒 + 放回数据 + server 启动,实测 10–20 秒;留足)。 */
export const CLOUD_COMPUTER_WAKE_TIMEOUT_MS = 120_000

/** 进入此刻这个状态已经超过 `limitMs`(默认叫醒时限);管家没给 since = 不知道,当作没超。`since` 是管家的钟,`now` 用 `serverNow()`。 */
export function cloudComputerOverdue(snapshot: Pick<CloudComputerSnapshot, 'since'>, now: number, limitMs = CLOUD_COMPUTER_WAKE_TIMEOUT_MS): boolean {
  const since = snapshot.since ? Date.parse(snapshot.since) : NaN
  return Number.isFinite(since) && now - since > limitMs
}

/**
 * 在它上面开会话 / 打开它上面的会话这类要一条活连接的动作之前:这台是云电脑就叫醒它,等到它真的在线。
 * 不是这个账号的云电脑 = 'not-cloud'(调用方照它本来的离线处理);醒了 = 'online'。
 * 管家拒绝(积分用完)、报错、不在了、等满了还没上线,都以 CloudComputerWakeError 带着原因失败 —— ❌ 一直「正在唤醒」。
 */
export async function wakeCloudComputerUntilOnline(input: {
  client: Pick<CloudComputerClient, 'state' | 'wake'>
  deviceId: string
  /** 那一行此刻在库里在不在线(心跳翻了才算醒好)。 */
  isOnline: (deviceId: string) => Promise<boolean>
  /** 每问到一次 /state 就交出来(渲染层据此更新界面上的「正在唤醒」)。 */
  onSnapshot?: (snapshot: CloudComputerSnapshot) => void
  timeoutMs?: number
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  signal?: AbortSignal
  /** 搬回本机那一次的叫醒:管家有家就放行,会员到期 / 积分用完也醒得来(不计费)。 */
  purpose?: CloudComputerWakeInput['purpose']
}): Promise<'not-cloud' | 'online'> {
  const sleep = input.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const now = input.now ?? Date.now
  const timeoutMs = input.timeoutMs ?? CLOUD_COMPUTER_WAKE_TIMEOUT_MS
  const deadline = now() + timeoutMs
  const read = async (): Promise<CloudComputerSnapshot> => {
    try {
      input.signal?.throwIfAborted()
      const snapshot = await input.client.state(input.signal)
      input.signal?.throwIfAborted()
      input.onSnapshot?.(snapshot)
      return snapshot
    } catch (error) {
      if (input.signal?.aborted) throw error
      throw new CloudComputerWakeError(
        'failed',
        error instanceof Error ? error.message : String(error),
        error instanceof CloudComputerError ? error.code : null,
      )
    }
  }
  const first = await read()
  if (first.deviceId !== input.deviceId) return 'not-cloud'
  if (first.state === 'error') throw new CloudComputerWakeError('failed', first.error ?? 'cloud computer reported an error', first.reason ?? null)
  if (first.state === 'asleep' || first.state === 'waking') {
    try {
      input.signal?.throwIfAborted()
      await input.client.wake(input.purpose ? { purpose: input.purpose } : undefined, input.signal)
    } catch (error) {
      if (error instanceof CloudComputerError) throw new CloudComputerWakeError('refused', error.message, error.code)
      throw error
    }
  }
  for (let snapshot = first; ; snapshot = await read()) {
    input.signal?.throwIfAborted()
    if (snapshot.state === 'error') throw new CloudComputerWakeError('failed', snapshot.error ?? 'cloud computer reported an error', snapshot.reason ?? null)
    if (snapshot.state === 'none') throw new CloudComputerWakeError('failed', 'cloud computer no longer exists', 'not_found')
    if (snapshot.state === 'awake' && (await input.isOnline(input.deviceId))) return 'online'
    if (now() >= deadline) {
      throw new CloudComputerWakeError('timeout', `cloud computer did not come online within ${Math.round(timeoutMs / 1000)} s`)
    }
    await sleep(2_000)
  }
}

/** 管家 /state 的 `reason` 词表,与服务端同一份。 */
const CLOUD_COMPUTER_SERVICE_REASONS = [
  'server_install_failed',
  'server_start_failed',
  'account_offline',
  'package_update_pending',
  'home_restore_failed',
  'host_unconfirmed',
  'assistant_create_failed',
  'assistant_busy',
  'login_expired',
  'device_removed',
  'provision_incomplete',
  'wake_incomplete',
  'sleep_incomplete',
  'close_incomplete',
  'computer_lost',
  'expired',
  'refund_due',
  'refund_pending',
  'account_banned',
  'account_unsupported',
] as const
type CloudComputerServiceReason = (typeof CLOUD_COMPUTER_SERVICE_REASONS)[number]

/**
 * 给人看的原因只有这几类,各端用自己的文案说(common 词条 `cloudComputer.reason.*`);管家原话、异常原文只进日志 ——
 * 仓库的「文案泄漏」闸:原因进日志,文案只留用户能照做的下一步。规定草稿要的「醒不来就当场说原因」靠的是分得清这几类:
 *  · plan_required 免费档(去升级)· credits_exhausted 积分用完(去充值)· membership_expired 会员到期(去续费,或搬回自己的电脑)
 *  · timeout 两分钟没醒来 · network 连不上云电脑服务
 *  · signed_out 登录失效 · gone 云电脑已经不在了 · failed 云电脑那边出了问题(管家报错、5xx、别的码)
 *  · CLOUD_COMPUTER_SERVICE_REASONS 管家在 /state 里说明的失败原因
 */
export type CloudComputerFailureKind =
  | CloudComputerServiceReason
  | 'plan_required'
  | 'credits_exhausted'
  | 'membership_expired'
  | 'timeout'
  | 'network'
  | 'signed_out'
  | 'gone'
  | 'failed'

function failureKindOfCode(code: string | null): CloudComputerFailureKind {
  if ((CLOUD_COMPUTER_SERVICE_REASONS as readonly (string | null)[]).includes(code)) return code as CloudComputerServiceReason
  switch (code) {
    case 'plan_required':
    case 'credits_exhausted':
    case 'membership_expired':
    case 'network':
      return code
    case 'unauthorized':
      return 'signed_out'
    case 'not_found':
      return 'gone'
    default:
      return 'failed'
  }
}

/** 再叫一次也还是一样的那几类:机器被收回、到期、钱退了、账号的事。界面不给「重试」。 */
const FINAL_FAILURES: ReadonlySet<CloudComputerFailureKind> = new Set(['computer_lost', 'expired', 'refund_due', 'refund_pending', 'account_banned', 'account_unsupported'])

export function cloudComputerRetryHelps(kind: CloudComputerFailureKind): boolean {
  return !FINAL_FAILURES.has(kind)
}

/** 叫醒没成的那个形状(跨 bundle 时只剩字段)→ 给人看的那一类。 */
export function cloudComputerFailureKindOf(failure: { reason?: string | null; code: string | null }): CloudComputerFailureKind {
  return failure.reason === 'timeout' ? 'timeout' : failureKindOfCode(failure.code)
}

/**
 * 管家那扇门(云端函数)说「环境未配置可选云电脑服务」:部署了、还没配管家地址(503 not_open)。不是出错 —— 客户端把云电脑这一块整个藏起来,
 * 和拿不到管家地址同一个样子;配上以后下一次问到就出现。门在、管家连不上(502 unavailable)、云端函数没部署(404)照旧是出错:
 * 404 分不清「没部署」和「地址拼错」,藏了就是静默坏掉。
 */
export function isCloudComputerNotOpen(error: unknown): boolean {
  return error instanceof CloudComputerError && error.code === 'not_open'
}

/** 一次开通 / 叫醒 / 关掉 / 读状态没成 → 给人看的那一类。 */
export function cloudComputerFailureKind(error: unknown): CloudComputerFailureKind {
  if (error instanceof CloudComputerWakeError) return cloudComputerFailureKindOf(error)
  if (error instanceof CloudComputerError) return failureKindOfCode(error.code)
  return 'failed'
}
