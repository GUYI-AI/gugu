import { capabilityOffered } from '@gugu/core/cloud/optionalServices'
import { replica } from '@/lib/replica'
import { getRendererSession } from '@/lib/sessionPublication'
import { createVoiceAccess, DeviceFreeCreditsFullError, gatewayVoiceInvoke, VoiceAccessError, type VoiceAccess, type VoiceAccessInvoke } from './voice-access'

/** One speech-to-text model the service offers; `name` and `tagline` are shown as given, never written by the client. */
interface VoiceModel {
  id: string; name: string; tagline: string
  /** The service lets this account connect before the press. Left out, it does not: the service can turn this off at any time. */
  preconnect?: boolean
}
/** The service's list: the recommended model is first and is `default`. No voice offered here: empty, default null. */
export interface VoiceModelList { models: VoiceModel[]; default: string | null }

function parseVoiceModels(data: Record<string, unknown>): VoiceModelList {
  const models = Array.isArray(data.models) ? data.models.flatMap((row: unknown) => {
    const { id, name, tagline, preconnect } = (row ?? {}) as Record<string, unknown>
    return typeof id === 'string' && id && typeof name === 'string' && name
      ? [{ id, name, tagline: typeof tagline === 'string' ? tagline : '', ...(preconnect === true && { preconnect }) }] : []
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
  // Voice runs on the official model service: an installation without it offers no voice model.
  read: async () => (await capabilityOffered('platform_models') ? fetchVoiceModels() : { models: [], default: null }),
  fresh: 10 * 60_000,
})

/**
 * A recording's access: the device's pick (Settings → Models → Voice input) from the service's current list.
 * Device preferences load on first use: they pull in the renderer, which the Node acceptance script cannot load.
 */
export function createGatewayVoiceAccess(chooseModel = async () => {
  const { readDevicePreferences } = await import('@/lib/devicePreferences')
  return chooseVoiceModel(await voiceModels.fetch(), readDevicePreferences().voiceInputModel)
}): VoiceAccess {
  const userId = getRendererSession()?.user.id
  const access = createVoiceAccess(body => gatewayVoiceInvoke(body, userId), chooseModel)
  return {
    ...access,
    async connect() {
      try {
        return await access.connect()
      } catch (error) {
        if (error instanceof VoiceAccessError && error.reason === 'no_credits' && userId && getRendererSession()?.user.id === userId) {
          const { platform } = await import('@/platform')
          const status = await platform.readDeviceFreeCreditsStatus?.(userId).catch(() => null)
          if (status === 'device_full' && getRendererSession()?.user.id === userId) {
            throw new DeviceFreeCreditsFullError()
          }
        }
        throw error
      }
    },
  }
}
