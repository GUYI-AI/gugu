import { registerStreamingAsr } from './streaming-asr'
import { readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { app, ipcMain, type WebContents } from 'electron'
import { z } from 'zod'
import { anySignal } from '@gugu/core/shared/anySignal'
import type { DeviceRpcHandlers } from '@gugu/core/cloud/deviceRpcResponder'
import { voiceCallAudioChannel, voiceCallChannel, voiceCallSpeakers, voiceCallDeviceRpc, voiceCallDeviceFrame,
  realtimeVoiceChannel, realtimeVoiceEvents, realtimeVoicePromptMaxLength, voiceCallChunkSize, voiceCallMaxWavChars, voiceCallPcmFrameBytes, voiceCallMaxPcmBytes } from '../../shared/agent-voice-call'
import { openRealtimeVoice } from './realtime'
import { streamRealtimeReport } from './realtime-report'
import { recognize, recordingPcm, synthesizePcm } from './doubao-protocol'

const id = z.uuid()
const requestSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('available') }),
  z.object({ type: z.literal('state'), sessionId: z.string().min(1).max(200), id, active: z.boolean(), prompt: z.string().trim().min(1).max(realtimeVoicePromptMaxLength).optional() }),
  z.object({ type: z.literal('transcribe'), id, wavBase64: z.string().max(voiceCallMaxWavChars) }),
  z.object({ type: z.literal('synthesize'), id, text: z.string().trim().min(1).max(500), preferences: z.object({
    speaker: z.enum(['default', 'xiaohe', 'vivi', 'yunzhou', 'xiaotian']), rate: z.number().int().min(-25).max(50),
  }).optional() }),
  z.object({ type: z.literal('cancel'), id }),
])

function localSpeechSettings(): Record<string, string | undefined> | null {
  const path = process.env.GUGU_DEV_VOICE_CALL_CONFIG
  if (process.platform !== 'darwin' || app.isPackaged || !path) return null
  try { return parseEnv(readFileSync(path, 'utf8')) }
  catch { return null }
}

function credentials(settings: Record<string, string | undefined> | null, operation: 'asr' | 'tts'): Record<string, string> | null {
  const key = settings?.SPEECH_API_KEY?.trim()
  if (key) return { 'X-Api-Key': key }
  const appId = settings?.SPEECH_APP_ID?.trim()
  const token = settings?.SPEECH_ACCESS_TOKEN?.trim()
  return appId && token
    ? { [operation === 'asr' ? 'X-Api-App-Key' : 'X-Api-App-Id']: appId, 'X-Api-Access-Key': token }
    : null
}

type SpeechRequest = Extract<z.infer<typeof requestSchema>, { type: 'transcribe' | 'synthesize' }>

const uploadSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('upload'), id, offset: z.number().int().min(0).max(voiceCallMaxWavChars),
    chunk: z.string().min(4).max(voiceCallChunkSize).regex(/^[A-Za-z0-9+/]+={0,2}$/) }),
  z.object({ type: z.literal('recognize'), id, length: z.number().int().min(1).max(voiceCallMaxWavChars) }),
])

export function registerAgentVoiceCall(getWindow: () => WebContents | undefined, accountId: () => string | null | undefined,
  announceVoiceCall: (sessionId: string, active: boolean, prompt?: string) => Promise<boolean>,
): DeviceRpcHandlers {
  const settings = localSpeechSettings()
  const available = credentials(settings, 'asr') !== null
  const pending = new Map<string, { owner: string; controller: AbortController }>()
  let registration = Promise.resolve()
  let call: { id: string; sessionId: string; owner: string; expires: number } | undefined

  registerStreamingAsr(getWindow, credentials(settings, 'asr'),
    settings?.SPEECH_STREAMING_ASR_RESOURCE_ID || settings?.SPEECH_ASR_RESOURCE_ID || 'volc.seedasr.sauc.duration',
    sender => call?.owner === `window:${sender.id}` && call.expires > Date.now())

  function setState(request: Extract<z.infer<typeof requestSchema>, { type: 'state' }>, owner: string, authorized: () => boolean) {
    const result = registration.then(async () => {
      if (!available || !authorized()) return false
      const sameCall = call?.id === request.id && call.owner === owner && call.sessionId === request.sessionId
      if (!request.active && !sameCall) return true
      if (request.active && call && !sameCall && call.expires > Date.now()) return false
      const delivered = await announceVoiceCall(request.sessionId, request.active, request.active ? request.prompt : undefined)
      call = request.active && delivered ? { id: request.id, sessionId: request.sessionId, owner, expires: Date.now() + 15_000 } : undefined
      return delivered
    })
    registration = result.then(() => {}, () => {})
    return result
  }

  function cancel(operationId: string, owner: string): void {
    const operation = pending.get(operationId)
    if (operation?.owner === owner) operation.controller.abort()
  }

  async function speech(request: SpeechRequest, owner: string, lifetime: AbortSignal, emit: (pcm: Buffer, sampleRate: number) => void | Promise<void>) {
    const headers = credentials(settings, request.type === 'transcribe' ? 'asr' : 'tts')
    if (!headers) throw new Error('Voice call unavailable')
    if (pending.has(request.id) || pending.size >= 3) throw new Error('Voice service busy')
    const controller = new AbortController()
    pending.set(request.id, { owner, controller })
    const signal = anySignal([controller.signal, lifetime, AbortSignal.timeout(15_000)])
    try {
      if (request.type === 'transcribe') {
        const pcm = recordingPcm(request.wavBase64, 480_044, 15_000)
        const text = await recognize(pcm, {
          url: 'wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_nostream', headers,
          resourceId: settings?.SPEECH_ASR_RESOURCE_ID || 'volc.seedasr.sauc.duration',
          maxFrameBytes: 512_000, maxTextLength: 2_000,
        }, signal)
        return { text }
      }
      const sampleRate = 24_000
      await synthesizePcm(request.text, {
        url: 'https://openspeech.bytedance.com/api/v3/tts/unidirectional/sse', headers,
        resourceId: settings?.SPEECH_TTS_RESOURCE_ID || 'seed-tts-2.0',
        speaker: request.preferences && request.preferences.speaker !== 'default'
          ? voiceCallSpeakers[request.preferences.speaker]
          : settings?.SPEECH_TTS_SPEAKER || voiceCallSpeakers.xiaohe,
        speechRate: request.preferences?.rate ?? 0, sampleRate,
        maxFrameBytes: 512_000, maxAudioBytes: voiceCallMaxPcmBytes,
      }, signal, audio => { signal.throwIfAborted(); return emit(audio, sampleRate) })
    } catch {
      throw new Error(signal.aborted ? 'Voice request canceled or timed out' : 'Doubao voice request failed')
    } finally {
      pending.delete(request.id)
    }
  }

  ipcMain.handle(voiceCallChannel, async (event, payload: unknown) => {
    const sender = event.sender
    if (sender !== getWindow() || event.senderFrame?.parent !== null) throw new Error('Voice call unavailable')
    const request = requestSchema.parse(payload)
    const owner = `window:${sender.id}`
    if (request.type === 'available') return available
    if (request.type === 'state') return setState(request, owner, () => sender === getWindow() && !sender.isDestroyed())
    if (request.type === 'cancel') return cancel(request.id, owner)
    const lifetime = new AbortController()
    const abort = () => lifetime.abort()
    const onNavigate = (_event: unknown, _url: string, sameDocument: boolean, mainFrame: boolean) => {
      if (mainFrame && !sameDocument) abort()
    }
    sender.once('destroyed', abort)
    sender.once('render-process-gone', abort)
    sender.on('did-start-navigation', onNavigate)
    try {
      return await speech(request, owner, lifetime.signal, (pcm, sampleRate) => {
        if (!sender.isDestroyed() && !lifetime.signal.aborted) sender.send(voiceCallAudioChannel, { id: request.id, pcm: Uint8Array.from(pcm), sampleRate })
      })
    } finally {
      sender.removeListener('destroyed', abort)
      sender.removeListener('render-process-gone', abort)
      sender.removeListener('did-start-navigation', onNavigate)
    }
  })

  const realtimeRequest = z.discriminatedUnion('type', [
    z.object({ type: z.literal('available') }),
    z.object({ type: z.literal('start'), id, preferences: z.object({
      speaker: z.enum(['default', 'xiaohe', 'vivi', 'yunzhou', 'xiaotian']), rate: z.number().int().min(-25).max(50),
    }), instructions: z.string().trim().min(1).max(realtimeVoicePromptMaxLength).optional(), greetOnConnect: z.boolean().optional() }),
    z.object({ type: z.literal('audio'), id, pcm: z.instanceof(Uint8Array).refine(pcm => pcm.length > 0 && pcm.length <= 3840 && pcm.length % 640 === 0) }),
    z.object({ type: z.literal('mute'), id, muted: z.boolean() }),
    z.object({ type: z.literal('cancel-response'), id }),
    z.object({ type: z.literal('result'), id, callId: z.string().min(1).max(200), output: z.string().max(48_000) }),
    z.object({ type: z.literal('speak-report'), id, attemptId: id, task: z.string().max(4_000), output: z.string().max(21_000) }),
    z.object({ type: z.literal('cancel-report'), id, attemptId: id }),
    z.object({ type: z.literal('context'), id, task: z.string().max(4_000), output: z.string().max(21_000) }),
    z.object({ type: z.literal('close'), id }),
  ])
  let realtime: { id: string; sender: WebContents; connection: ReturnType<typeof openRealtimeVoice>; voice: string; rate: number; key: string; report?: { attemptId: string; controller: AbortController } } | undefined
  function startRealtime(command: Extract<z.infer<typeof realtimeRequest>, { type: 'start' }>, sender: WebContents) {
    const key = settings?.SPEECH_API_KEY?.trim()
    if (!key) throw new Error('DSH speech API key is required for realtime calls')
    realtime?.connection.close()
    const voice = command.preferences.speaker === 'default'
      ? settings?.SPEECH_REALTIME_SPEAKER || voiceCallSpeakers.xiaohe : voiceCallSpeakers[command.preferences.speaker]
    const rate = command.preferences.rate
    const connection = openRealtimeVoice({ 'X-Api-Key': key }, voice, rate,
    event => {
      if (event.type === 'closed') {
        if (realtime?.connection === connection) {
          realtime.report?.controller.abort()
          realtime = undefined
        }
        sender.removeListener('destroyed', close)
        sender.removeListener('render-process-gone', close)
        sender.removeListener('did-start-navigation', onNavigate)
      }
      if (!sender.isDestroyed()) sender.send(realtimeVoiceEvents, { id: command.id, event })
    }, { instructions: command.instructions, greetOnConnect: command.greetOnConnect })
    const close = () => connection.close()
    const onNavigate = (_event: unknown, _url: string, sameDocument: boolean, mainFrame: boolean) => {
      if (mainFrame && !sameDocument) close()
    }
    realtime = { id: command.id, sender, connection, voice, rate, key }
    sender.once('destroyed', close)
    sender.once('render-process-gone', close)
    sender.on('did-start-navigation', onNavigate)
    return connection.ready
  }

  ipcMain.handle(realtimeVoiceChannel, async (event, payload: unknown) => {
    const sender = event.sender
    if (sender !== getWindow() || event.senderFrame?.parent !== null) throw new Error('Voice call unavailable')
    const command = realtimeRequest.parse(payload)
    if (command.type === 'available') return Boolean(settings?.SPEECH_API_KEY?.trim())
    if (command.type === 'start') return startRealtime(command, sender)
    if (realtime?.id !== command.id || realtime.sender !== sender) {
      if (command.type === 'close' || command.type === 'cancel-report') return
      throw new Error('Realtime voice session is closed')
    }
    const connection = realtime.connection
    switch (command.type) {
      case 'audio': connection.audio(command.pcm); break
      case 'mute': connection.mute(command.muted); break
      case 'cancel-response': connection.cancelResponse(); break
      case 'result': connection.result(command.callId, command.output); break
      case 'context': connection.context(command.task, command.output); break
      case 'speak-report': {
        const state = realtime
        state.report?.controller.abort()
        const { attemptId } = command
        const controller = new AbortController()
        state.report = { attemptId, controller }
        const emit = (event: import('../../shared/agent-voice-call').RealtimeVoiceEvent) => {
          if (realtime === state && state.report?.controller === controller && !controller.signal.aborted && !sender.isDestroyed()) {
            sender.send(realtimeVoiceEvents, { id: state.id, event })
          }
        }
        void streamRealtimeReport(state.key, state.voice, state.rate, command.task, command.output,
          controller.signal, pcm => emit({ type: 'report-audio', attemptId, pcm })).then(
          () => emit({ type: 'report-end', attemptId }),
          () => emit({ type: 'report-failed', attemptId }),
        ).finally(() => { if (state.report?.controller === controller) state.report = undefined })
        break
      }
      case 'cancel-report':
        if (realtime.report?.attemptId === command.attemptId) realtime.report.controller.abort()
        break
      case 'close': connection.close(); break
    }
  })

  if (!available) return {}
  let upload: { owner: string; id: string; wav: string; expires: number } | undefined
  function appendUpload(data: Extract<z.infer<typeof uploadSchema>, { type: 'upload' }>, owner: string) {
    if (data.offset === 0) upload = { owner, id: data.id, wav: '', expires: Date.now() + 15_000 }
    if (upload?.owner !== owner || upload.id !== data.id || upload.expires <= Date.now() ||
      upload.wav.length !== data.offset || data.offset + data.chunk.length > voiceCallMaxWavChars) throw new Error('Invalid audio upload')
    upload.wav += data.chunk
    return {}
  }

  function takeUpload(data: Extract<z.infer<typeof uploadSchema>, { type: 'recognize' }>, owner: string): string {
    if (upload?.owner !== owner || upload.id !== data.id || upload.expires <= Date.now() || upload.wav.length !== data.length) {
      throw new Error('Incomplete audio upload')
    }
    const wav = upload.wav
    upload = undefined
    return wav
  }

  return {
    [voiceCallDeviceRpc]: async (payload, { request: envelope, asker, publishEvent }) => {
      const authorized = () => accountId() === envelope.user_id
      if (!asker || !authorized()) return { error: { code: 'forbidden', message: 'Voice call unavailable' } }
      const owner = `${envelope.user_id}:${asker.id}`
      const request = requestSchema.safeParse(payload)
      const data = request.success ? request.data : uploadSchema.parse(payload)
      if (data.type === 'available') return { result: true }
      if (data.type === 'state') {
        if (!data.active && upload?.owner === owner) upload = undefined
        const lifetime = new AbortController()
        const detach = asker.onDetached(() => lifetime.abort())
        try {
          const result = await setState(data, owner, () => authorized() && !lifetime.signal.aborted)
          if (result && data.active && lifetime.signal.aborted) {
            void setState({ ...data, active: false }, owner, authorized).catch(() => {})
          }
          return { result }
        } finally { detach() }
      }
      if (data.type === 'cancel') {
        if (upload?.owner === owner && upload.id === data.id) upload = undefined
        cancel(data.id, owner)
        return {}
      }
      if (call?.owner !== owner || call.expires <= Date.now() || data.type === 'transcribe') {
        return { error: { code: 'inactive', message: 'Voice call inactive' } }
      }
      if (data.type === 'upload') return appendUpload(data, owner)
      const lifetime = new AbortController()
      const detach = asker.onDetached(() => lifetime.abort())
      try {
        if (data.type === 'recognize') {
          const wavBase64 = takeUpload(data, owner)
          return { result: await speech({ type: 'transcribe', id: data.id, wavBase64 }, owner, lifetime.signal, () => {}) }
        }
        let sequence = 0
        await speech(data, owner, lifetime.signal, async (pcm, sampleRate) => {
          for (let offset = 0; offset < pcm.length; offset += voiceCallPcmFrameBytes) {
            lifetime.signal.throwIfAborted()
            if (!authorized()) throw new Error('Voice call unavailable')
            await publishEvent({ type: voiceCallDeviceFrame, id: data.id, sequence: sequence++, sampleRate,
              pcm: pcm.subarray(offset, offset + voiceCallPcmFrameBytes).toString('base64') })
          }
        })
        return { result: sequence }
      } finally { detach() }
    },
  }
}
