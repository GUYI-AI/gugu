import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { edition } from '@gugu/edition/main'
import { invokeMediaModelAccess } from '../model-access'
import { GENERATE_VIDEO_TOOL, videoArtifact, type SessionVideoGeneration } from '../mcp/gugu-video-generation'
import { accountToolsAvailable, accountToolsTicket, replaceAccountToolsTicket } from './account-tools-ticket'
import { platformToolFailure, videoJobFailure } from './platform-tool-failure'

const VIDEO_ROUTE = '/v1/videos'
/** Refusals that name the choice itself (a model not offered, a price over the cap): nothing was reserved or charged. */
const CHOICE_REFUSALS = new Set(['model_unavailable', 'price_cap_exceeded'])
/** The service no longer takes this ticket. It checks that before it reserves or submits anything. */
const TICKET_REFUSALS = new Set(['session_ended', 'session_not_found'])

/**
 * generate_video on the account tools ticket (gugu-dev#2548): the service submits the job with the ticket's gateway token
 * and places the finished video in `chatId` itself, so it arrives even when this computer is offline by then.
 */
export function platformVideoGeneration(): SessionVideoGeneration {
  return {
    available: accountToolsAvailable,
    async run({ chatId, callId, prompt, durationSeconds, model, options }, authenticate, signal) {
      // A transport retry within this invocation reuses its paid job. Each new invocation generates a new video.
      const call_id = createHash('sha256').update(chatId).update('\0').update(callId).digest('hex')
      /** One model-access call on the login's ticket, sent again on its replacement if the service had ended it. */
      const onTicket = async (body: { action: 'generate_video' | 'video_status' } & Record<string, unknown>) => {
        const auth = await authenticate(signal)
        const held = await accountToolsTicket(auth, signal)
        if (!held.callableRoutes[VIDEO_ROUTE]?.length) {
          throw platformToolFailure('This account cannot generate videos.', 'not-charged', 'Video generation is not available to this account.')
        }
        const send = (session_id: string) => invokeMediaModelAccess(auth, { ...body, session_id }, signal).catch((error: unknown) => {
          // A submission is admitted on its price, so what is left may be only too little for this one.
          const stop = body.action === GENERATE_VIDEO_TOOL ? edition.funding.stop(error) : null
          throw stop ? new Error(stop.message('this-request')) : error
        })
        return send(held.id).catch(async (error: unknown) => {
          if (!TICKET_REFUSALS.has(String((error as { reason?: unknown } | null)?.reason))) throw error
          return send((await replaceAccountToolsTicket(auth, held, signal)).id)
        })
      }
      let result = await onTicket({
        action: GENERATE_VIDEO_TOOL, chat_id: chatId, call_id, prompt, durationSeconds,
        ...(model === undefined ? {} : { model }), ...(options === undefined ? {} : { options }),
      }).catch((error: unknown) => {
        const reason = (error as { reason?: unknown } | null)?.reason
        if (typeof reason !== 'string' || !CHOICE_REFUSALS.has(reason)) throw error
        throw platformToolFailure(`The video service refused this model choice: ${(error as Error).message}.`, 'not-charged',
          'Call session_list_models with output_modalities video to see the video models and prices available, then choose one, or leave model out to use the default.')
      })
      const { jobId } = result
      if (typeof jobId !== 'string') throw new Error('The video service did not return a job ID')
      const admitted = {
        ...(typeof result.model === 'string' ? { model: result.model } : {}),
        ...(typeof result.price_cny === 'number' || result.price_cny === null ? { price_cny: result.price_cny as number | null } : {}),
      }
      while (result.status === 'queued' || result.status === 'running' || result.status === 'publishing') {
        await delay(2500, undefined, { signal: signal })
        result = await onTicket({ action: 'video_status', job_id: jobId })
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
  }
}
