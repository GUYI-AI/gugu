import { randomUUID } from 'node:crypto'
import { createLogger } from '../lib/logger'
import { SpeechProviderFailure } from './doubao-protocol'

const log = createLogger('agent-voice-call')

// Never serialize provider errors, request bodies, audio or credentials.
export function voiceFailure(operation: string, id: string = randomUUID()) {
  const started = Date.now()
  return (reason: 'network' | 'protocol' | 'rejected' | 'timeout' | 'busy' | 'config', error?: unknown, path?: string) => {
    log.warn({ operation, id, durationMs: Date.now() - started, path,
      reason: error instanceof SpeechProviderFailure ? error.reason : reason,
      errorType: error instanceof Error ? error.constructor.name : undefined }, 'Voice call failed')
  }
}
