import { anySignal } from '@gugu/core/shared/anySignal'
import { egress } from '@gugu/core/shared/egress'
import { withinCredentialDeadline } from '../foundation/platform-credential/platform-credential-proxy'
import {
  TRANSCRIPTION_ROUTE, transcriptionMarkdown, type SessionAudioTranscription,
} from '../mcp/gugu-audio-transcription'
import { credentialForRuntimeRequest, platformSpendBlockedForSession, platformToolRelayForSession } from './sessionpage-platform-model'
import { gatewayRefusal, platformToolFailure } from './platform-tool-failure'

const MODEL = 'gpt-transcribe'
const DIARIZATION_MODEL = 'gpt-4o-transcribe-diarize'
const modelFor = (diarize: boolean) => diarize ? DIARIZATION_MODEL : MODEL

export function platformAudioTranscriptionForSession(sessionId: string): SessionAudioTranscription {
  const relay = (...models: string[]) => platformToolRelayForSession(sessionId, TRANSCRIPTION_ROUTE, models)
  return {
    available: (diarize) => !!(diarize === undefined ? relay(MODEL, DIARIZATION_MODEL) : relay(modelFor(diarize))),
    run: async (file, diarize, requestSignal) => {
      const model = modelFor(diarize)
      if (!relay(model)) throw new Error('The current platform session does not grant this transcription mode')
      const blocked = platformSpendBlockedForSession(sessionId)
      if (blocked) throw new Error(blocked)
      const signal = anySignal([requestSignal, AbortSignal.timeout(120_000)])
      signal.throwIfAborted()
      const token = await withinCredentialDeadline(credentialForRuntimeRequest(sessionId))
      const baseUrl = relay(model)
      if (!baseUrl) throw new Error('Platform transcription access is no longer available')
      const body = new FormData()
      body.set('file', file)
      body.set('model', model)
      body.set('response_format', diarize ? 'diarized_json' : 'json')
      if (diarize) body.set('chunking_strategy', 'auto')
      let response: Response
      try {
        response = await egress.fetch(`${baseUrl.replace(/\/$/, '')}${TRANSCRIPTION_ROUTE}`, {
          method: 'POST', headers: { Authorization: `Bearer ${token}` }, body, signal, redirect: 'error',
        })
      } catch {
        throw signal.aborted
          ? platformToolFailure('The transcription was cancelled or timed out.', 'may-be-charged', 'Try again, or with a shorter recording.')
          : platformToolFailure('The transcription service could not be reached.', 'not-charged', 'Try again in a moment.')
      }
      if (!response.ok) throw await gatewayRefusal(response, 'transcription')
      let result: unknown
      try { result = await response.json() } catch {
        throw signal.aborted
          ? platformToolFailure('The transcription was cancelled or timed out.', 'may-be-charged', 'Try again, or with a shorter recording.')
          : platformToolFailure('The transcription service answered with an unreadable result.', 'may-be-charged', 'Try again.')
      }
      return transcriptionMarkdown(result, diarize)
    },
  }
}
