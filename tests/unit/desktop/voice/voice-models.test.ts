import { expect, it } from 'vitest'
import { VoiceAccessError } from '../../../../apps/desktop/src/lib/voice/voice-access'
import { chooseVoiceModel, fetchVoiceModels } from '../../../../apps/desktop/src/lib/voice/voice-models'

const list = { models: [{ id: 'gpt-live-transcribe', name: 'GPT Live Transcribe', tagline: '推荐，边说边出字' }, { id: 'gpt-transcribe', name: 'GPT Transcribe', tagline: '说完再出字' }], default: 'gpt-live-transcribe' }

it('reads the service list as given and asks only for voice_models', async () => {
  const bodies: Record<string, unknown>[] = []
  expect(await fetchVoiceModels(async body => { bodies.push(body); return list })).toEqual(list)
  expect(bodies).toEqual([{ action: 'voice_models', purpose: 'voice_transcription' }])
  await expect(fetchVoiceModels(async () => ({ ...list, default: 'gone' }))).rejects.toBeInstanceOf(VoiceAccessError)
})

it('lets a client connect before the press only for a model the service says so for', async () => {
  const marked = async (preconnect?: unknown) =>
    (await fetchVoiceModels(async () => ({ ...list, models: [{ ...list.models[0], preconnect }] }))).models[0].preconnect
  expect(await marked(true)).toBe(true)
  for (const other of [undefined, false, null, 1, 'true']) expect(await marked(other)).toBeUndefined()
})

it('follows the recommended model until one is picked, keeps the pick while listed, and falls back silently', () => {
  expect(chooseVoiceModel(list, null)).toBe('gpt-live-transcribe')
  expect(chooseVoiceModel({ ...list, default: 'gpt-transcribe' }, null)).toBe('gpt-transcribe')
  expect(chooseVoiceModel(list, 'gpt-transcribe')).toBe('gpt-transcribe')
  expect(chooseVoiceModel(list, 'gpt-4o-transcribe')).toBe('gpt-live-transcribe')
})

it('treats a service without voice as an empty list, and a recording there as model_unavailable', async () => {
  const none = await fetchVoiceModels(async () => { throw new VoiceAccessError('model_unavailable') })
  expect(none).toEqual({ models: [], default: null })
  expect(() => chooseVoiceModel(none, 'gpt-live-transcribe')).toThrow(expect.objectContaining({ reason: 'model_unavailable' }))
})
