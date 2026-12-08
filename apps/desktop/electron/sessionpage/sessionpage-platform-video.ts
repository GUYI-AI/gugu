import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { invokeMediaModelAccess } from '../model-access'
import { GENERATE_VIDEO_TOOL, videoArtifact, type SessionVideoGeneration } from '../mcp/gugu-video-generation'
import { heldPlatformModelForSession, platformCredentialGenerationForSession } from './sessionpage-platform-model'
import { platformToolFailure, videoJobFailure } from './platform-tool-failure'

const VIDEO_ROUTE = '/v1/videos'
/** Refusals that name the choice itself (a model not offered, a price over the cap): nothing was reserved or charged. */
const CHOICE_REFUSALS = new Set(['model_unavailable', 'price_cap_exceeded'])

export function platformVideoGenerationForSession(sessionId: string): SessionVideoGeneration {
  function available(): boolean {
    const routes = heldPlatformModelForSession(sessionId)?.modelCapability?.platformCallableRoutes
    return Boolean(routes?.[VIDEO_ROUTE]?.length && platformCredentialGenerationForSession(sessionId))
  }
  function accessSessionId(): string {
    const id = platformCredentialGenerationForSession(sessionId)
    if (!id || !available()) throw new Error('The current platform session does not grant video generation')
    return id
  }
  return {
    available,
    async run({ chatId, callId, prompt, durationSeconds, model, options }, authenticate, signal) {
      // A transport retry within this invocation reuses its paid job. Each new invocation generates a new video.
      const call_id = createHash('sha256').update(sessionId).update('\0').update(callId).digest('hex')
      let result = await invokeMediaModelAccess(await authenticate(signal), {
        action: GENERATE_VIDEO_TOOL, session_id: accessSessionId(), chat_id: chatId, call_id, prompt, durationSeconds,
        ...(model === undefined ? {} : { model }), ...(options === undefined ? {} : { options }),
      }, signal).catch((error: unknown) => {
        const reason = (error as { reason?: unknown } | null)?.reason
        if (typeof reason !== 'string' || !CHOICE_REFUSALS.has(reason)) throw error
        throw platformToolFailure(`The video service refused this model choice: ${(error as Error).message}.`, 'not-charged',
          'Call media_models to see the video models and prices available, then choose one, or leave model out to use the default.')
      })
      const { jobId } = result
      if (typeof jobId !== 'string') throw new Error('The video service did not return a job ID')
      const admitted = {
        ...(typeof result.model === 'string' ? { model: result.model } : {}),
        ...(typeof result.price_cny === 'number' || result.price_cny === null ? { price_cny: result.price_cny as number | null } : {}),
      }
      while (result.status === 'queued' || result.status === 'running' || result.status === 'publishing') {
        await delay(2500, undefined, { signal: signal })
        result = await invokeMediaModelAccess(await authenticate(signal), {
          action: 'video_status', session_id: accessSessionId(), job_id: jobId,
        }, signal)
      }
      if (result.status !== 'completed') {
        const failure = result.error as { code?: unknown; message?: unknown } | undefined
        throw videoJobFailure(jobId, String(result.status), typeof failure?.code === 'string' ? failure.code : undefined,
          typeof failure?.message === 'string' ? failure.message : undefined)
      }
      const artifact = videoArtifact.safeParse(result.artifact)
      if (!artifact.success) throw new Error(`Video job ${jobId} has no valid published file`)
      return { ...artifact.data, ...admitted }
    },
    async models(authenticate, signal) {
      if (!available()) throw new Error('The current platform session does not grant video generation')
      return invokeMediaModelAccess(await authenticate(signal), { action: 'media_models', modality: 'video' }, signal)
    },
  }
}
