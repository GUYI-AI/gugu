import { anySignal } from '@gugu/core/shared/anySignal'
import { egress } from '@gugu/core/shared/egress'
import { withinCredentialDeadline } from '../foundation/platform-credential/platform-credential-proxy'
import {
  TRANSCRIPTION_ROUTE, transcriptionMarkdown, type SessionAudioTranscription,
} from '../mcp/gugu-audio-transcription'
import { credentialForRuntimeRequest, platformToolRelayForSession } from './sessionpage-platform-model'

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
        throw new Error(signal.aborted ? 'Transcription was cancelled or timed out' : 'Transcription could not reach the platform gateway')
      }
      if (!response.ok) {
        void response.body?.cancel().catch(() => {})
        throw new Error(`Transcription failed (HTTP ${response.status})`)
      }
      let result: unknown
      try { result = await response.json() } catch {
        throw new Error(signal.aborted ? 'Transcription was cancelled or timed out' : 'The transcription gateway returned invalid JSON')
      }
      return transcriptionMarkdown(result, diarize)
    },
  }
}
