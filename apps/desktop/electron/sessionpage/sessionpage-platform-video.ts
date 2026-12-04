import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { invokeVideoModelAccess } from '../model-access'
import { GENERATE_VIDEO_TOOL, videoArtifact, type SessionVideoGeneration } from '../mcp/gugu-video-generation'
import { heldPlatformModelForSession, platformCredentialGenerationForSession } from './sessionpage-platform-model'

const VIDEO_ROUTE = '/v1/videos'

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
    async run({ chatId, callId, prompt, durationSeconds, model }, authenticate, signal) {
      // A transport retry within this invocation reuses its paid job. Each new invocation generates a new video.
      const call_id = createHash('sha256').update(sessionId).update('\0').update(callId).digest('hex')
      let result = await invokeVideoModelAccess(await authenticate(signal), {
        action: GENERATE_VIDEO_TOOL, session_id: accessSessionId(), chat_id: chatId, call_id, prompt, durationSeconds, model,
      }, signal)
      const { jobId } = result
      if (typeof jobId !== 'string') throw new Error('The video service did not return a job ID')
      while (result.status === 'queued' || result.status === 'running' || result.status === 'publishing') {
        await delay(2500, undefined, { signal: signal })
        result = await invokeVideoModelAccess(await authenticate(signal), {
          action: 'video_status', session_id: accessSessionId(), job_id: jobId,
        }, signal)
      }
      if (result.status !== 'completed') {
        const failure = result.error as { code?: unknown } | undefined
        const reason = typeof failure?.code === 'string' ? ` (${failure.code})` : ''
        throw new Error(`Video job ${jobId} ended with status ${String(result.status)}${reason}`)
      }
      const artifact = videoArtifact.safeParse(result.artifact)
      if (!artifact.success) throw new Error(`Video job ${jobId} has no valid published file`)
      return artifact.data
    },
  }
}
