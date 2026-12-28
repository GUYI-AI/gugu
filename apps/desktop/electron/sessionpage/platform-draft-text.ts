import type { RuntimeAuthProvider } from '@gugu/core'
import { egress } from '@gugu/core/shared/egress'
import { customModelRefFromOption } from '@gugu/session-core/models/custom-model'
import { createLogger } from '../lib/logger'
import {
  issuePlatformModelAccess,
  listPlatformModels,
  modelAccessFailureReason,
  revokePlatformModelAccess,
  type IssuedModelAccess,
} from '../model-access'
import type { PlatformDraftAnswer, PlatformDraftRequest } from '../session/main/core/pull-requests/draft/platform-draft-hook'
import { contentText, GATEWAY_REFUSAL_CODES, QUIET_TICKET_REASONS } from '../platform-utility-model'
import { INSTALLATION_DEFAULT_MODEL } from '../../src/session/shared/core/app-settings'
import { SESSION_TITLE_DEFAULT_MODEL } from '../../src/session/shared/core/sessions/session-title-namer'
import { appSettingsService } from './host-api/session-state'
import { guguAgentUserIdForSession } from './sessionpage-session-agent'

const log = createLogger('pr-draft')

/** The ledger's name for what this ticket paid for, like the title namer's. */
const DRAFT_ENGINE_ID = 'gugu-pr-draft'
const PROTOCOL = 'openai-chat-completions'
const MAX_ANSWER_TOKENS = 4_000

type Auth = RuntimeAuthProvider

/** The session's model when it takes a plain chat completion on this account, else the naming model (null = off). */
async function draftModel(auth: Auth, modelId: string): Promise<string | null> {
  const own = (await listPlatformModels(auth)).find((model) => model.id === modelId)
  if (own?.enabled && own.protocols.includes(PROTOCOL) && !own.requiresMembership) return modelId
  const naming = (await appSettingsService.get('sessions')).titleModel
  // A ticket is signed for a Gugu model: neither the factory setting nor a model on the user's own connection is one.
  return naming === INSTALLATION_DEFAULT_MODEL || customModelRefFromOption(naming) ? SESSION_TITLE_DEFAULT_MODEL : naming
}

async function complete(access: IssuedModelAccess, prompt: string, signal: AbortSignal): Promise<PlatformDraftAnswer> {
  const response = await egress.fetch(`${access.relayUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${access.token}` },
    body: JSON.stringify({
      model: access.model,
      max_tokens: MAX_ANSWER_TOKENS,
      messages: [{ role: 'user', content: prompt }],
      ...(access.reasoningEfforts[0] ? { reasoning_effort: access.reasoningEfforts[0] } : {}),
    }),
    signal,
  })
  const payload = (await response.json().catch(() => null)) as { error?: { code?: unknown } } | null
  if (response.ok) return { ok: true, text: contentText(payload) ?? '', model: access.model }
  const code = payload?.error?.code
  const refused = response.status === 402 || response.status === 403 || (typeof code === 'string' && GATEWAY_REFUSAL_CODES.has(code))
  log.warn({ model: access.model, status: response.status, code }, 'pr draft: the model request was not answered')
  return { ok: false, error: { type: refused ? 'platform_refused' : 'platform_failed' } }
}

/** Which way the ticket or the request failed. */
function failure(error: unknown): PlatformDraftAnswer {
  const reason = modelAccessFailureReason(error)
  if (reason === 'signed-out') return { ok: false, error: { type: 'platform_signed_out' } }
  return { ok: false, error: { type: QUIET_TICKET_REASONS.has(reason) ? 'platform_refused' : 'platform_failed' } }
}

/**
 * A pull request draft for a session on a Gugu model: one completion, on that model and the session's agent, on its
 * own ticket. A model that cannot be asked this way (another protocol only) gives way to the naming model.
 */
export function createPlatformDraftText(authProvider: () => Auth | null) {
  return async ({ sessionId, modelId, prompt, signal }: PlatformDraftRequest): Promise<PlatformDraftAnswer> => {
    const auth = authProvider()
    const agentUserId = auth ? await guguAgentUserIdForSession(sessionId, process.env) : null
    if (!auth || !agentUserId) return { ok: false, error: { type: 'platform_signed_out' } }

    let access: IssuedModelAccess | null = null
    try {
      const model = await draftModel(auth, modelId)
      if (!model) return { ok: false, error: { type: 'platform_no_model' } }
      signal.throwIfAborted()
      access = await issuePlatformModelAccess({
        authProvider: auth, agentUserId, engineId: DRAFT_ENGINE_ID, modelId: model, protocol: PROTOCOL, sessionId,
      })
      if (access.membershipLocked.includes(model) || access.membershipLocked.includes(access.model)) {
        log.warn({ sessionId, model }, 'pr draft: the model is locked behind a membership')
        return { ok: false, error: { type: 'platform_refused' } }
      }
      signal.throwIfAborted()
      return await complete(access, prompt, signal)
    } catch (error) {
      if (signal.aborted) throw error
      log.warn({ sessionId, err: error }, 'pr draft: no draft from the platform')
      return failure(error)
    } finally {
      if (access) void settle(auth, access.accessSessionId)
    }
  }
}

async function settle(auth: Auth, accessSessionId: string): Promise<void> {
  await revokePlatformModelAccess(auth, accessSessionId).catch((error: unknown) => {
    log.warn({ err: error, accessSessionId }, 'pr draft: ticket not settled; the ledger settles it on exit')
  })
}
