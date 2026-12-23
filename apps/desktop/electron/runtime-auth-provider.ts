import { createLogger } from './lib/logger'
import { RuntimeAuthExpiredError, RuntimeAuthUnavailableError, accessTokenExpirySeconds, type RuntimeAuth, type RuntimeAuthProvider } from '@gugu/core'
import { serverNow } from '@gugu/core/shared/serverClock'

/**
 * F33 渲染进程推给主进程的会话 —— 桌面主进程登录态的唯一来源。GoTrue 会话本体在渲染进程里，协调器每接受一次会话
 * (登录、每次续期)就经 `human-auth-session:write` 推一份过来，登出 / 会话永久丢失时经 `human-auth-session:clear` 说一声、
 * 并说清是哪一种。主进程 ❌ 回头去问渲染进程，也 ❌ 自己续期(续期只归渲染进程的协调器,#6736)。
 *
 * `undefined` = 本进程起来后还没收到过(冷启动、协调器还没恢复完会话):当作没登录 —— 推送一到,
 * `onHumanAuthSessionChanged` 就叫设备宿主当场重新确立 owner。`null` = 登出了。`'lost'` = 会话永久丢了(#484)。
 */
export type PushedRuntimeAuth = RuntimeAuth | 'lost' | null | undefined

/** The window renews 120 s before expiry; a token this close to it has missed that, and a request with it may land expired. */
const PUSHED_TOKEN_MARGIN_SECONDS = 30

/**
 * @@@pushed-token-expiry - main never sends a token it can tell is spent. A token at or near its `exp` (a sleeping laptop's
 * window renews late, its timers stopped with the machine) is not handed out: the read fails as the login service not
 * answering yet, and the window is asked to renew it through its own refresh — still the one refresher. Asked once per
 * token the window received; the window's refresh owns retries and backoff. `forceRefresh` asks nothing: a live token is
 * not renewed early (a wake would cost a /token each), and one the backend refused comes through `onElectronAccessTokenExpired`.
 */
export function createPushedRuntimeAuthProvider(
  pushedAuth: () => PushedRuntimeAuth,
  /** `requestRenewal`: whether a window was there to be asked. */
  renewal: { requestRenewal: (accessToken: string) => boolean; nowSeconds?: () => number },
): RuntimeAuthProvider {
  const now = renewal.nowSeconds ?? (() => serverNow() / 1_000)
  let asked: string | null = null
  const ask = (accessToken: string): void => {
    if (asked === accessToken) return
    if (renewal.requestRenewal(accessToken)) asked = accessToken
  }
  return {
    async getAuth() {
      const pushed = pushedAuth()
      // 永久丢失 → 带类型的错，宿主据此发一次性的独立信号。
      if (pushed === 'lost') throw new RuntimeAuthExpiredError('Session permanently lost')
      if (!pushed) return null
      const exp = accessTokenExpirySeconds(pushed.accessToken)
      if (exp !== null && exp - PUSHED_TOKEN_MARGIN_SECONDS <= now()) {
        ask(pushed.accessToken)
        throw new RuntimeAuthUnavailableError(`The window has not renewed the sign-in: its access token expires at ${new Date(exp * 1_000).toISOString()}`)
      }
      return pushed
    },
  }
}

export interface HumanAuthChangePermit {
  leave(): Promise<void>
  mutate<T>(operation: () => Promise<T>): Promise<T>
}
interface HumanAuthSessionHost<Mirror extends { access_token: string; refresh_token?: string | null }, Written, Cleared> {
  toAuth: (tokens: { accessToken: string; refreshToken?: string | null }) => RuntimeAuth | null
  set: (auth: PushedRuntimeAuth) => void
  /** Revokes what the outgoing identity authorised (the projection signer) — before persistence is awaited. */
  revoke: () => void
  persist: (mirror: Mirror) => Promise<Written>
  erase: () => Promise<Cleared>
  /** session-life tears the old account down before its credentials are replaced or cleared (contract v3.1 #10). */
  leaveIfChanging: (nextUserId: string | null) => Promise<void>
  enter: () => Promise<void>
  /** Everyone else learns of the change after it is recorded, whether persistence succeeded or not. */
  changed: () => void
  /** Optional native account-closure barrier. Runtime drains happen before it;
   * only the short in-memory and on-disk credential mutation is serialized. */
  mutate?<T>(nextUserId: string | null, operation: () => Promise<T>): Promise<T>
  /** Native eligibility and source generation are captured before lifecycle effects. */
  prepareChange?(nextUserId: string | null): Promise<HumanAuthChangePermit>
}

/**
 * `human-auth-session:write` / `:clear`. 先记再写盘:落盘失败也不该让主进程继续用续期前的那份;
 * 换号、登出时旧身份的授权(投屏签名)在等盘之前就收回 —— 写盘再慢,也不延长旧账号的权限。
 */
export function createHumanAuthSessionIpc<Mirror extends { access_token: string; refresh_token?: string | null }, Written, Cleared>(
  host: HumanAuthSessionHost<Mirror, Written, Cleared>,
) {
  const mutate = <T>(owner: string | null, operation: () => Promise<T>) => host.mutate ? host.mutate(owner, operation) : operation()
  return {
    async write(mirror: Mirror): Promise<Written> {
      const next = host.toAuth({ accessToken: mirror.access_token, refreshToken: mirror.refresh_token })
      const change = await host.prepareChange?.(next?.userId ?? null)
      await (change ? change.leave() : host.leaveIfChanging(next?.userId ?? null))
      let changed = false
      try {
        const operation = async () => {
          changed = true
          // Publish only the resolved identity. An intermediate empty owner disconnects the serving account on renewal.
          host.set(next)
          host.revoke()
          return host.persist(mirror)
        }
        return await (change ? change.mutate(operation) : mutate(next?.userId ?? null, operation))
      } finally {
        if (changed) { host.changed(); await host.enter() }
      }
    },
    async clear(reason: unknown): Promise<Cleared> {
      const change = await host.prepareChange?.(null)
      await (change ? change.leave() : host.leaveIfChanging(null))
      let changed = false
      try {
        const operation = async () => {
          changed = true
          host.set(reason === 'lost' ? 'lost' : null)
          host.revoke()
          return host.erase()
        }
        return await (change ? change.mutate(operation) : mutate(null, operation))
      } finally {
        if (changed) host.changed()
      }
    },
  }
}

interface DesktopAccountChangeEffects {
  /** `sameAccount`: a new token for the account already signed in, which is not a change of identity. */
  notifyPublication: (sameAccount: boolean) => void
  state: Readonly<{ pushedHumanAuth: PushedRuntimeAuth; emdashBridgeModule: Pick<typeof import('./sessionpage/emdash-main-bridge'), 'setSessionNameOwner' | 'passwordVaultOwnerChanged'> | null }>
  markRendererAccountKnown: () => void
  resumeClosure: () => void
  wakeQuestions: () => Promise<unknown>
  notifyExternalImport: () => void
  resumeDeclaredUploads: () => void
  invalidateProjection: () => void
  accountId: () => string | null
  adoptCloudSessionNames: () => Promise<void> | undefined
  notifyNativeFiles: (owner: string | null) => Promise<unknown>
  refreshRealtimeAuth: () => Promise<unknown>
  notifyDevice: () => void
  notifyTunnels: () => void
  localDeviceId: () => Promise<unknown>
  handOffWechat: () => void
  refreshPlatformCredentials: () => void
}

/** #5906 Rebind the device owner and command wake on auth changes; waiting for reconciliation can take 30 seconds. */
export function createDesktopAccountChangeHandler(effects: DesktopAccountChangeEffects): () => void {
  // @@@same-account-refresh - Every token refresh (hourly) comes through here as well as a sign-in, a sign-out and a
  // switch. The account is compared so native publication tells them apart; everything below still runs each time,
  // since it needs the fresh token.
  let account: string | null | undefined
  return () => {
    const now = effects.accountId()
    effects.notifyPublication(now === account)
    account = now
    if (effects.state.pushedHumanAuth !== undefined) effects.markRendererAccountKnown()
    effects.resumeClosure()
    void effects.wakeQuestions()
    effects.notifyExternalImport()
    effects.resumeDeclaredUploads()
    effects.invalidateProjection()
    void effects.state.emdashBridgeModule?.setSessionNameOwner(effects.accountId())
      .then(() => effects.adoptCloudSessionNames())
      .catch(error => createLogger('sessionpage/names').error({ error: String(error) }, 'Task name owner change failed'))
    // The vault of an account that left is locked now, not on its next use (the window may show it again before then).
    void effects.state.emdashBridgeModule?.passwordVaultOwnerChanged(effects.accountId())
      .catch(error => createLogger('password-vault').warn({ error: String(error) }, 'Password vault lock on account change failed'))
    void effects.notifyNativeFiles(effects.accountId()).catch(error => createLogger('files').warn({ error: String(error) }, 'File handle cleanup failed'))
    void effects.refreshRealtimeAuth().catch((error: unknown) => {
      createLogger('device-runtime/auth').warn({ error: String(error) }, 'Realtime account auth update failed')
    })
    effects.notifyDevice()
    effects.notifyTunnels()
    // Resolve the local device after sign-in so the window refreshes its device list.
    void effects.localDeviceId()
    void effects.handOffWechat()
    effects.refreshPlatformCredentials()
  }
}
