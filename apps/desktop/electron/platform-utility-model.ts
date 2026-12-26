/**
 * One small call to a platform model on the product's own behalf (naming a session, saying what an agent is doing):
 * a ticket signed in the agent's name (`model-access issue`, billed like its other calls), one Chat Completions
 * request, and the ticket settled.
 *
 * Not being allowed to spend is not a fault: no credits, a model that needs a membership, a team allowance used up or
 * signed out end `refused` / `signed-out` and are logged at info. A broken path (the model is off the list or not on
 * Chat Completions, the service is unreachable) ends `failed` and is logged at warn: every later call would fail too.
 */
import { egress } from '@gugu/core/shared/egress'
import type { RuntimeAuthProvider } from '@gugu/core'
import {
  issuePlatformModelAccess,
  modelAccessFailureReason,
  revokePlatformModelAccess,
  type IssuedModelAccess,
  type ModelAccessFailureReason,
} from './model-access'
import type { createLogger } from './lib/logger'

const PROTOCOL = 'openai-chat-completions'

/** 网关替模型回的「不给」(gugu-speak 渠道的错误码):积分用完、这一档要会员。 */
export const GATEWAY_REFUSAL_CODES = new Set(['credits_exhausted', 'membership_required'])

/** 签票被拒、但这是账号此刻的档位或额度,不是故障。 */
export const QUIET_TICKET_REASONS: ReadonlySet<ModelAccessFailureReason> = new Set<ModelAccessFailureReason>([
  'membership-required',
  'team-monthly-cap-reached',
  'team-credits-exhausted',
])

/** 模型回的 content:字符串,或 [{type:'text', text}] 一串。 */
export function contentText(payload: unknown): string | null {
  const content = (payload as { choices?: { message?: { content?: unknown } }[] } | null)?.choices?.[0]?.message?.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((part) => (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string' ? (part as { text: string }).text : ''))
      .join('')
  }
  return null
}

export type UtilityModelAnswer =
  /** `content` is null when the reply carries none. */
  | { outcome: 'answered'; content: string | null }
  | { outcome: 'signed-out' | 'refused' | 'timeout' | 'failed' }

export interface UtilityModelCall {
  authProvider: RuntimeAuthProvider
  agentUserId: string
  /** Not a harness: the name this use signs its tickets under, so the ledger tells the uses apart. */
  engineId: string
  modelId: string
  sessionId: string
  /** The Chat Completions body for the ticket that came back (its route name and the reasoning levels it takes). */
  body: (model: string, reasoningEfforts: readonly string[]) => Record<string, unknown>
  /** For the ticket and the request together; nothing is retried. */
  timeoutMs: number
  log: Pick<ReturnType<typeof createLogger>, 'info' | 'warn'>
  /** How the log names this use. */
  label: string
  /** What the caller does when there is no answer, said after the log line: ", keeping the current title". */
  kept: string
}

class Timeout extends Error {}

export async function callUtilityModel(input: UtilityModelCall): Promise<UtilityModelAnswer> {
  const { authProvider, modelId: model, sessionId, log, label, kept } = input
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Timeout()), input.timeoutMs)
  const expired = new Promise<never>((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(new Timeout()), { once: true })
  })
  // 每一处等待都与它赛跑、自己接住它的拒绝;这一条只是让「预算刚好在两处等待之间到」不变成未处理的拒绝。
  expired.catch(() => undefined)
  const revoke = async (access: IssuedModelAccess): Promise<void> => {
    await revokePlatformModelAccess(authProvider, access.accessSessionId).catch((error: unknown) => {
      log.warn({ err: error, accessSessionId: access.accessSessionId }, `${label}: ticket not settled; the ledger settles it on exit`)
    })
  }
  const issuing = issuePlatformModelAccess({
    authProvider,
    agentUserId: input.agentUserId,
    engineId: input.engineId,
    modelId: model,
    protocol: PROTOCOL,
    sessionId,
  })
  let access: IssuedModelAccess | null = null
  try {
    try {
      access = await Promise.race([issuing, expired])
    } catch (error) {
      if (error instanceof Timeout) {
        // 票在预算之后才签回来:那张票没人用,签回来就结掉。
        void issuing.then((late) => revoke(late)).catch(() => undefined)
        return { outcome: 'timeout' }
      }
      const reason = modelAccessFailureReason(error)
      if (reason === 'signed-out') return { outcome: 'signed-out' }
      // 没会员、团队额度到顶 = 这个账号此刻不该花这笔钱,与关掉一样安静。别的原因(模型下架或不在这条协议上、
      // 服务连不上)是这条路坏了:每一次都会照样失败,❌ 当成「不给」吞掉。
      if (QUIET_TICKET_REASONS.has(reason)) {
        log.info({ sessionId, model, reason, err: error }, `${label}: no platform ticket for this account${kept}`)
        return { outcome: 'refused' }
      }
      log.warn({ sessionId, model, reason, err: error }, `${label}: could not get a platform ticket${kept}`)
      return { outcome: 'failed' }
    }
    if (access.membershipLocked.includes(model) || access.membershipLocked.includes(access.model)) {
      log.info({ sessionId, model }, `${label}: the chosen model needs a membership on this account${kept}`)
      return { outcome: 'refused' }
    }

    let response: Response
    try {
      response = await Promise.race([
        egress.fetch(`${access.relayUrl}/v1/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${access.token}` },
          body: JSON.stringify(input.body(access.model, access.reasoningEfforts)),
          signal: controller.signal,
        }),
        expired,
      ])
    } catch (error) {
      if (error instanceof Timeout || controller.signal.aborted) return { outcome: 'timeout' }
      log.warn({ sessionId, model, err: error }, `${label}: the model request did not go through`)
      return { outcome: 'failed' }
    }
    const payload = (await Promise.race([response.json(), expired]).catch((error: unknown) => {
      if (error instanceof Timeout) throw error
      return null
    })) as unknown
    if (!response.ok) {
      // 网关明说不给 = 与没积分一样安静:402 / 403,或咕咕替模型说话的那几个错误码(积分用完时实测回的是
      // 400 + `credits_exhausted`,「花不出去也照常签」的票就落在这一格)。别的状态是真故障。
      const code = (payload as { error?: { code?: unknown } } | null)?.error?.code
      if (response.status === 402 || response.status === 403 || (typeof code === 'string' && GATEWAY_REFUSAL_CODES.has(code))) {
        log.info({ sessionId, model, status: response.status, code }, `${label}: the gateway refused${kept}`)
        return { outcome: 'refused' }
      }
      log.warn({ sessionId, model, status: response.status }, `${label}: the model request failed`)
      return { outcome: 'failed' }
    }
    return { outcome: 'answered', content: contentText(payload) }
  } catch (error) {
    if (error instanceof Timeout) return { outcome: 'timeout' }
    throw error
  } finally {
    clearTimeout(timer)
    if (access) void revoke(access)
  }
}
