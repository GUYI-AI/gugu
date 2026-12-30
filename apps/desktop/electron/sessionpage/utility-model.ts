/**
 * Which model answers a small call Gugu makes on its own behalf (naming a session, saying what an agent is doing),
 * and how it is asked. Settings holds the choice: what the installation provides (the factory value), a Gugu model
 * id, or a `custom:` model on one of the user's connections.
 *
 * - A connection model: one request to that connection, on the user's own key. Removed since: the default below.
 * - Where the installation offers Gugu models: a platform ticket (../platform-utility-model.ts), for the chosen one
 *   or, by default, the one this use names.
 * - Where it offers none: the connection model the session itself runs on. A session on its engine's own sign-in has
 *   no address Gugu can call: `unavailable`.
 */
import { capabilityOffered } from '@gugu/core/cloud/optionalServices'
import { customModelRefFromOption } from '@gugu/session-core/models/custom-model'
import { INSTALLATION_DEFAULT_MODEL } from '../../src/session/shared/core/app-settings'
import { callUtilityModel, type UtilityModelCall } from '../platform-utility-model'
import { completeWithConnection, type ConnectionTarget } from '../session/main/core/agents/connection-completion'
import { pickedConnectionTarget, sessionConnectionTarget } from '../session/main/core/agents/custom-models'

export type UtilityModelAnswer =
  /** `own`: no Gugu model was involved; the call went to one of the user's connections, or nothing could be asked. */
  | ((
    /** `content` is null when the reply carries none. */
    | { outcome: 'answered'; content: string | null }
    | { outcome: 'signed-out' | 'refused' | 'timeout' | 'failed' }
  ) & { own?: true })
  | { outcome: 'unavailable'; own: true }

export interface UtilityModelRequest extends UtilityModelCall {
  /** The Gugu model the factory setting stands for where the installation offers Gugu models. */
  guguModelId: string
}

async function askConnection(
  { model, ...connection }: ConnectionTarget & { model: string },
  input: UtilityModelRequest,
): Promise<UtilityModelAnswer> {
  const { sessionId, log, label, kept } = input
  // The same words the platform is sent; the output limit and reasoning level are left to the connection.
  const { messages } = input.body(model, []) as { messages: [{ content: string }, { content: string }] }
  const signal = AbortSignal.timeout(input.timeoutMs)
  try {
    const answer = await completeWithConnection(connection, { model, system: messages[0].content, prompt: messages[1].content }, signal)
    if (answer.ok) return { outcome: 'answered', content: answer.text || null, own: true }
    log.warn({ sessionId, model, protocol: connection.protocol, status: answer.status }, `${label}: the connection refused the request${kept}`)
    return { outcome: 'failed', own: true }
  } catch (error) {
    if (signal.aborted) return { outcome: 'timeout', own: true }
    log.warn({ sessionId, model, err: error }, `${label}: the model request did not go through${kept}`)
    return { outcome: 'failed', own: true }
  }
}

export async function askUtilityModel(input: UtilityModelRequest): Promise<UtilityModelAnswer> {
  let { modelId } = input
  const picked = customModelRefFromOption(modelId)
  if (picked) {
    const target = await pickedConnectionTarget(picked)
    if (target) return askConnection(target, input)
    modelId = INSTALLATION_DEFAULT_MODEL
  }
  if (await capabilityOffered('platform_models')) {
    return callUtilityModel({ ...input, modelId: modelId === INSTALLATION_DEFAULT_MODEL ? input.guguModelId : modelId })
  }
  const target = await sessionConnectionTarget(input.sessionId)
  return target ? askConnection(target, input) : { outcome: 'unavailable', own: true }
}
