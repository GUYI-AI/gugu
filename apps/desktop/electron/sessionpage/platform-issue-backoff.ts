import { RuntimeAuthError } from '@gugu/core'
import type { HostCatalog } from '../../shared/host-localization'
import { modelAccessFailureReason, modelAccessRefusalDetail, type ModelAccessFailureReason } from '../model-access'
import { platformCatalogStaleChannel } from '../../src/session/shared/core/agents/platform-model'
import { events } from '../session/main/lib/events'
import { edition } from '@gugu/edition/main'

/** 按需签发签不出来时,agent 那一侧看到的原因(文案随宿主语言,见 host-localization credentialUnavailable)。 */
type PlatformCredentialUnavailableKind = keyof HostCatalog['sessionPlatform']['credentialUnavailable']

/** 原因(`modelAccessFailureReason`)→ agent 界面上那一句的键。积分用完不在签发时拒(网关自己说),所以没有那一句。 */
const CREDENTIAL_UNAVAILABLE_COPY: Record<ModelAccessFailureReason, PlatformCredentialUnavailableKind> = {
  'signed-out': 'signedOut',
  'membership-required': 'membership',
  'model-unavailable': 'modelUnavailable',
  'unreachable': 'unreachable',
  'service-unavailable': 'serviceUnavailable',
  'refused': 'refused',
  'local-failure': 'localFailure',
  'host-failure': 'hostFailure',
  // The edition that stopped the allowance says why (`funding.stop`); this is only what is left without it.
  'team-monthly-cap-reached': 'serviceUnavailable',
  'team-credits-exhausted': 'serviceUnavailable',
}

function unavailableKind(reason: ModelAccessFailureReason, cause: unknown): PlatformCredentialUnavailableKind {
  const cannotPurchase = (cause as { cannotPurchase?: boolean } | null)?.cannotPurchase
  return reason === 'membership-required' && cannotPurchase ? 'membershipUnbuyable' : CREDENTIAL_UNAVAILABLE_COPY[reason]
}

export class PlatformCredentialUnavailableError extends Error {
  readonly kind: PlatformCredentialUnavailableKind
  readonly detail?: string
  readonly code?: 'credits_exhausted'
  readonly reason_code?: string
  constructor(readonly reason: ModelAccessFailureReason, cause: unknown) {
    super(`platform runtime credential could not be reissued: ${reason}`, { cause })
    this.name = 'PlatformCredentialUnavailableError'
    this.kind = unavailableKind(reason, cause)
    this.detail = reason === 'refused' ? modelAccessRefusalDetail(cause) : undefined
    const stop = edition.funding.stop(cause)
    if (stop) { this.code = 'credits_exhausted'; this.reason_code = stop.reasonCode }
  }
}

/** 一次签发失败对用户意味着什么。控制面的原话只进日志,❌ 不送到 agent 界面上。 */
export function classifyCredentialIssueFailure(error: unknown): PlatformCredentialUnavailableKind {
  return unavailableKind(modelAccessFailureReason(error), error)
}

/**
 * 按需签发失败后的退避:第 n 次连续失败之后,这条会话 10s·2^(n-1) 内(封顶 5 分钟)的要票请求
 * 当场拿到同一个原因,不打控制面。
 *
 * 频率与代价:取票脚本/回环中转只在 agent 真要发请求时才来(claude 每个请求最多 3 次,官方文档
 * 「Helper failures」),每次命中退避窗口只花一次本机内存查表;打到控制面的签发(一次 model-access
 * issue,含额度查询与网关调用)每条会话最多 10s、20s、40s、80s、160s 各一次,之后每 5 分钟一次。
 * ❌ 以前:rotate 拒签 → 500 → curl `--retry-delay 1` 每秒重打一次,无止境。
 */
export function credentialIssueBackoffMs(attempts: number): number {
  return Math.min(10_000 * 2 ** Math.max(0, attempts - 1), 5 * 60_000)
}

type IssueBackoff = {
  agentUserId: string | undefined
  /**
   * 替哪个模型签失败的(`null` = 签之前说不出,存量会话按 agent 级配置签)。
   * #7092 换了模型(会员模型被拒、换个免费的)= 另一次签发,❌ 拿旧模型的拒绝作答。
   */
  modelId: string | null
  error: PlatformCredentialUnavailableError
  attempts: number
  retryAt: number
}
/**
 * 每条会话最近一次签发失败。取票(credentialForRuntimeRequest)与会话重建(resolvePlatformModelForSession)
 * **共用这一份**判断:退避窗口内两条路都当场给同一个原因,❌ 打控制面。按会话 id 记、❌ 挂在会话手里的那份票上 ——
 * 重建会先结清旧票(那份记录随之没了),挂在票上的话重建一次就绕开了窗口。签成功即清空。
 * #6938 也记下是替哪个 agent 签的:失败说的是那个身份。会话换了身份(云端删了旧的、名册铸了新的),
 * 旧身份的「agent is not owned by caller」❌ 替新身份作答 —— 新身份照常去签。
 */
const issueBackoffs = new Map<string, IssueBackoff>()

export function activeIssueBackoff(sessionId: string, agentUserId: string | undefined, modelId: string | null): IssueBackoff | null {
  const backoff = issueBackoffs.get(sessionId)
  return backoff && backoff.agentUserId === agentUserId && sameIssueModel(backoff.modelId, modelId) && Date.now() < backoff.retryAt
    ? backoff
    : null
}

/** 两边都说得出模型、且不是同一个,才算换了模型;有一边说不出就按同一次签发(与改动前一致)。 */
function sameIssueModel(a: string | null, b: string | null): boolean {
  return a === null || b === null || a === b
}

export function recordIssueFailure(
  sessionId: string,
  agentUserId: string | undefined,
  modelId: string | null,
  error: unknown,
): IssueBackoff {
  const unavailable = new PlatformCredentialUnavailableError(modelAccessFailureReason(error), error)
  if (unavailable.reason === 'model-unavailable') events.emit(platformCatalogStaleChannel, undefined)
  // 本机还没登录(请求根本没发出去)不记退避:照样失败、照样说原因,但退避护的是控制面,这一下打不到它 ——
  // 记下了,登录后的第一次要票还要白等一个窗口(开机认回之后,登录前来要票是常态)。
  // 控制面回的 401(登录失效)照旧退避:那一下是真打到了。
  if (error instanceof RuntimeAuthError) {
    issueBackoffs.delete(sessionId)
    return { agentUserId, modelId, error: unavailable, attempts: 0, retryAt: Date.now() }
  }
  const previous = issueBackoffs.get(sessionId)
  const sameTarget = previous && previous.agentUserId === agentUserId && sameIssueModel(previous.modelId, modelId)
  const attempts = (sameTarget ? previous.attempts : 0) + 1
  const backoff = { agentUserId, modelId, error: unavailable, attempts, retryAt: Date.now() + credentialIssueBackoffMs(attempts) }
  issueBackoffs.set(sessionId, backoff)
  return backoff
}

/** 测试口:用例之间别把上一条留下的退避带过去。 */
export function resetPlatformIssueBackoffsForTest(): void {
  issueBackoffs.clear()
}

/** 人点了重试(起任务页 / 私聊横幅的重试、恢复重试、「我开好了」):这条会话真去问一次,❌ 拿窗口里的旧原因作答(#7103)。 */
export function clearPlatformIssueBackoff(sessionId: string): void {
  issueBackoffs.delete(sessionId)
}
