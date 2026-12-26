import { randomUUID } from 'node:crypto'
import { createLogger } from '../lib/logger'

const log = createLogger('agent-voice-call')

/** A failure the call ingress named (`{request_id, code, retryable}`), or a broken exchange with it. */
export class VoiceCallIngressError extends Error {
  constructor(readonly code: string) {
    super(`Voice call ingress ${code}`)
  }
}

/** Where the wait for one spoken batch went: `acceptedMs` covers the ticket check, `firstAudioMs` the provider's start. */
export function speechTiming(requestId: string, characters: number) {
  const at = Date.now()
  let acceptedMs: number | undefined
  let firstAudioMs: number | undefined
  return {
    accepted() { acceptedMs = Date.now() - at },
    audio() { firstAudioMs ??= Date.now() - at },
    done() { log.info({ requestId, at, characters, acceptedMs, firstAudioMs, doneMs: Date.now() - at }, 'Voice call speech finished') },
  }
}

// Never serialize provider errors, request bodies, audio or credentials.
export function voiceFailure(operation: string, id: string = randomUUID()) {
  const started = Date.now()
  return (reason: 'network' | 'protocol' | 'rejected' | 'timeout' | 'busy' | 'config', error?: unknown, path?: string) => {
    log.warn({ operation, id, durationMs: Date.now() - started, path,
      reason, ingressCode: error instanceof VoiceCallIngressError ? error.code : undefined,
      errorType: error instanceof Error ? error.constructor.name : undefined }, 'Voice call failed')
  }
}
