import { anySignal } from '@gugu/core/shared/anySignal'
import { egress } from '@gugu/core/shared/egress'
import { REGION_MODELS } from '@gugu/core/shared/regionModels'
import {
  TRANSCRIPTION_ROUTE, transcriptionMarkdown, type SessionAudioTranscription,
} from '../mcp/gugu-audio-transcription'
import { accountToolsAvailable, accountToolsTicket } from './account-tools-ticket'
import { gatewayRefusal, platformToolFailure } from './platform-tool-failure'

const MODELS = REGION_MODELS.fileTranscribe

/** transcribe_audio on the account tools ticket (gugu-dev#2548): every session on any harness, one fixed model per mode. */
export function platformAudioTranscription(): SessionAudioTranscription {
  return {
    available: () => !!MODELS && accountToolsAvailable(),
    run: async (file, diarize, authenticate, requestSignal) => {
      if (!MODELS) throw platformToolFailure('Transcription is not available here.', 'not-charged', 'Do not retry.')
      const model = diarize ? MODELS.speakers : MODELS.plain
      const signal = anySignal([requestSignal, AbortSignal.timeout(120_000)])
      const ticket = await accountToolsTicket(await authenticate(signal), signal)
      if (!ticket.callableRoutes[TRANSCRIPTION_ROUTE]?.includes(model)) {
        throw platformToolFailure(`This account cannot transcribe${diarize ? ' with speaker labels' : ''}.`, 'not-charged',
          diarize ? 'Try again without diarize.' : 'Transcription is not available on this plan.')
      }
      if (ticket.spendBlocked) throw new Error(ticket.spendBlocked)
      signal.throwIfAborted()
      const { token, relayUrl: baseUrl } = ticket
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
