import { randomUUID } from 'node:crypto'
import { createLogger } from '../lib/logger'

const log = createLogger('agent-voice-call')

/** A failure the call ingress named (`{request_id, code, retryable}`), or a broken exchange with it. */
export class VoiceCallIngressError extends Error {
  constructor(readonly code: string) {
    super(`Voice call ingress ${code}`)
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
