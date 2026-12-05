import { replica } from '@/lib/replica'
import { gatewayVoiceInvoke, VoiceAccessError, type VoiceAccessInvoke } from './voice-access'

/** One speech-to-text model the service offers; `name` and `tagline` are shown as given, never written by the client. */
export interface VoiceModel { id: string; name: string; tagline: string }
/** The service's list: the recommended model is first and is `default`. No voice offered here: empty, default null. */
export interface VoiceModelList { models: VoiceModel[]; default: string | null }

export function parseVoiceModels(data: Record<string, unknown>): VoiceModelList {
  const models = Array.isArray(data.models) ? data.models.flatMap((row: unknown) => {
    const { id, name, tagline } = (row ?? {}) as Record<string, unknown>
    return typeof id === 'string' && id && typeof name === 'string' && name
      ? [{ id, name, tagline: typeof tagline === 'string' ? tagline : '' }] : []
  }) : []
  if (typeof data.default !== 'string' || !models.some(model => model.id === data.default)) throw new VoiceAccessError('internal')
  return { models, default: data.default }
}

export async function fetchVoiceModels(invoke: VoiceAccessInvoke = gatewayVoiceInvoke): Promise<VoiceModelList> {
  try { return parseVoiceModels(await invoke({ action: 'voice_models', purpose: 'voice_transcription' })) }
  catch (error) {
    if (error instanceof VoiceAccessError && error.reason === 'model_unavailable') return { models: [], default: null }
    throw error
  }
}

/** The device's pick while the service still lists it; otherwise (never picked, or withdrawn) the recommended one, silently. */
export function chooseVoiceModel(list: VoiceModelList, picked: string | null): string {
  if (picked && list.models.some(model => model.id === picked)) return picked
  if (list.default === null) throw new VoiceAccessError('model_unavailable')
  return list.default
}

/** The settings row and every recording read this one list. */
export const voiceModels = replica({
  name: 'voiceModels',
  scope: 'account',
  read: () => fetchVoiceModels(),
  fresh: 10 * 60_000,
})
