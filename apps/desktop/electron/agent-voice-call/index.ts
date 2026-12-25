import { voiceFailure } from './diagnostics'
import { registerStreamingAsr } from './streaming-asr'
import { readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { app, ipcMain, type WebContents } from 'electron'
import { z } from 'zod'
import { anySignal } from '@gugu/core/shared/anySignal'
import type { DeviceRpcHandlers } from '@gugu/core/cloud/deviceRpcResponder'
import { type RealtimeVoiceEvent, voiceCallAudioChannel, voiceCallChannel, voiceCallSpeakers, voiceCallDeviceRpc, voiceCallDeviceFrame,
  realtimeVoiceChannel, realtimeVoiceEvents, realtimeVoicePromptMaxLength, voiceCallChunkSize, voiceCallMaxWavChars, voiceCallPcmFrameBytes, voiceCallMaxPcmBytes } from '../../shared/agent-voice-call'
import { openRealtimeVoice } from './realtime'
import { streamRealtimeReport } from './realtime-report'
import { recognize, recordingPcm, synthesizePcm } from './doubao-protocol'

const id = z.uuid()
const requestSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('available') }),
  z.object({ type: z.literal('state'), sessionId: z.string().min(1).max(200), id, active: z.boolean(), busy: z.boolean().optional(), prompt: z.string().trim().min(1).max(realtimeVoicePromptMaxLength).optional() }),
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
  catch (error) { voiceFailure('settings')('config', error, path); return null }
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
  announceVoiceCall: (sessionId: string, active: boolean, callId: string, prompt?: string) => Promise<boolean>,
): DeviceRpcHandlers {
  const settings = localSpeechSettings()
  const available = credentials(settings, 'asr') !== null
  const pending = new Map<string, { owner: string; controller: AbortController }>()
  let registration = Promise.resolve()
  let call: { id: string; sessionId: string; owner: string; expires: number; started: number; activity: number; account: ReturnType<typeof accountId> } | undefined

  function limit(owner: string, id?: string): 'idleLimit' | 'durationLimit' | undefined {
    if (!call || call.account !== accountId() || call.owner !== owner || (id && id !== call.id)) return
    const now = Date.now()
    if (now - call.started >= 60 * 60_000) return 'durationLimit'
    if (now - call.activity >= 5 * 60_000) return 'idleLimit'
  }
  function active(owner: string, id?: string) {
    const now = Date.now()
    return !!call && call.account === accountId() && call.owner === owner && (!id || id === call.id) &&
      now < call.expires && !limit(owner, id)
  }
  function heard(owner: string) {
    if (call && active(owner)) call.activity = Date.now()
  }

  registerStreamingAsr(getWindow, credentials(settings, 'asr'),
    settings?.SPEECH_STREAMING_ASR_RESOURCE_ID || settings?.SPEECH_ASR_RESOURCE_ID || 'volc.seedasr.sauc.duration',
    sender => active(`window:${sender.id}`), sender => heard(`window:${sender.id}`))

  function applyRegistration(request: Extract<z.infer<typeof requestSchema>, { type: 'state' }>, owner: string,
    account: ReturnType<typeof accountId>, sameCall: boolean, delivered: boolean, authorized: () => boolean) {
    // A missed renewal must not revoke the previous lease before its deadline.
    if (!request.active) call = undefined
    else if (delivered) {
      if (!authorized() || account !== accountId()) return false
      if (sameCall && call) {
        if (!active(owner, request.id)) return false
        if (request.busy) heard(owner)
        call.expires = Date.now() + 15_000
      } else {
        call = { id: request.id, sessionId: request.sessionId, owner, account,
          expires: Date.now() + 15_000, started: Date.now(), activity: Date.now() }
      }
    }
    if (realtime && !active(realtime.peer.owner, realtime.id)) realtime.connection.close()
    return delivered
  }

  function setState(request: Extract<z.infer<typeof requestSchema>, { type: 'state' }>, owner: string, authorized: () => boolean) {
    const warn = voiceFailure('registration', request.id)
    const result = registration.then(async () => {
      if (!available || !authorized()) return false
      const sameCall = call?.id === request.id && call.owner === owner && call.sessionId === request.sessionId
      if (!request.active && !sameCall) return true
      if (request.active && sameCall) {
        const reason = limit(owner, request.id)
        if (reason) return reason
      }
      const account = accountId()
      if (request.active && call && (sameCall ? !active(owner, request.id) : active(call.owner))) return false
      const delivered = await announceVoiceCall(request.sessionId, request.active, request.id, request.active ? request.prompt : undefined)
      return applyRegistration(request, owner, account, sameCall, delivered, authorized)
    })
    registration = result.then(() => {}, error => warn('rejected', error))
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
    const warn = voiceFailure(request.type, request.id)
    const signal = anySignal([controller.signal, lifetime, AbortSignal.timeout(15_000)])
    try {
      if (request.type === 'transcribe') {
        const pcm = recordingPcm(request.wavBase64, 480_044, 15_000)
        const text = await recognize(pcm, {
          url: 'wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_nostream', headers,
          resourceId: settings?.SPEECH_ASR_RESOURCE_ID || 'volc.seedasr.sauc.duration',
          maxFrameBytes: 512_000, maxTextLength: 2_000,
        }, signal)
        if (text.trim()) heard(owner)
        return { text }
      }
      heard(owner)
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
    } catch (error) {
      if (!controller.signal.aborted && !lifetime.aborted) warn(signal.aborted ? 'timeout' : 'network', error)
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
    if (!active(owner)) throw new Error('Voice call inactive')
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
    z.object({ type: z.literal('close'), id }),
  ])
  type VoicePeer = {
    owner: string
    streamId?: string
    emit: (event: RealtimeVoiceEvent) => void
    onClose: (close: () => void) => () => void
  }
  let realtime: { id: string; peer: VoicePeer; connection: ReturnType<typeof openRealtimeVoice>; voice: string; rate: number; key: string; report?: { attemptId: string; controller: AbortController } } | undefined
  function startRealtime(command: Extract<z.infer<typeof realtimeRequest>, { type: 'start' }>, peer: VoicePeer) {
    const key = settings?.SPEECH_API_KEY?.trim()
    if (!key) throw new Error('DSH speech API key is required for realtime calls')
    if (realtime && active(realtime.peer.owner, realtime.id)) throw new Error('Voice call busy')
    realtime?.connection.close()
    const voice = command.preferences.speaker === 'default'
      ? settings?.SPEECH_REALTIME_SPEAKER || voiceCallSpeakers.xiaohe : voiceCallSpeakers[command.preferences.speaker]
    const rate = command.preferences.rate
    const connection = openRealtimeVoice({ 'X-Api-Key': key }, voice, rate,
    event => {
      if (event.type === 'speech-start' || event.type === 'speech-end' || event.type === 'audio') heard(peer.owner)
      if (event.type === 'closed') {
        clearInterval(timer)
        if (realtime?.connection === connection) {
          realtime.report?.controller.abort()
          realtime = undefined
        }
        detach()
      }
      peer.emit(event.type === 'closed' ? { ...event, reason: limit(peer.owner, command.id) } : event)
    }, { instructions: command.instructions, greetOnConnect: command.greetOnConnect })
    realtime = { id: command.id, peer, connection, voice, rate, key }
    const timer = setInterval(() => {
      if (!active(peer.owner, command.id)) connection.close()
    }, 1000)
    const detach = peer.onClose(() => connection.close())
    return connection.ready
  }

  // The next microphone packet can arrive before the watchdog tick. Deliver
  // the terminal reason before a generic uplink failure can mask it.
  function closeAtLimit(owner: string, id: string, streamId?: string) {
    if (realtime?.id !== id || realtime.peer.owner !== owner || realtime.peer.streamId !== streamId ||
        !limit(owner, id)) return false
    realtime.connection.close()
    return true
  }

  function handleRealtime(command: z.infer<typeof realtimeRequest>, peer: VoicePeer) {
    if (command.type === 'available') return Boolean(settings?.SPEECH_API_KEY?.trim())
    const cleanup = command.type === 'close' || command.type === 'cancel-report'
    if (closeAtLimit(peer.owner, command.id, peer.streamId)) return
    if (!active(peer.owner, command.id)) {
      if (cleanup) return
      throw new Error('Voice call inactive')
    }
    if (command.type === 'start') return startRealtime(command, peer)
    if (realtime?.id !== command.id || realtime.peer.owner !== peer.owner || realtime.peer.streamId !== peer.streamId) {
      if (cleanup) return
      throw new Error('Realtime voice session is closed')
    }
    const connection = realtime.connection
    switch (command.type) {
      case 'audio': connection.audio(command.pcm); break
      case 'mute': connection.mute(command.muted); break
      case 'cancel-response': connection.cancelResponse(); break
      case 'result': connection.result(command.callId, command.output); break
      case 'speak-report': {
        heard(peer.owner)
        const state = realtime
        state.report?.controller.abort()
        const { attemptId } = command
        const controller = new AbortController()
        state.report = { attemptId, controller }
        const emit = (event: import('../../shared/agent-voice-call').RealtimeVoiceEvent) => {
          if (realtime === state && state.report?.controller === controller && !controller.signal.aborted) {
            state.peer.emit(event)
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
  }

  ipcMain.handle(realtimeVoiceChannel, (event, payload: unknown) => {
    const sender = event.sender
    if (sender !== getWindow() || event.senderFrame?.parent !== null) throw new Error('Voice call unavailable')
    const command = realtimeRequest.parse(payload)
    return handleRealtime(command, {
      owner: `window:${sender.id}`,
      emit: event => {
        if ('id' in command && !sender.isDestroyed()) sender.send(realtimeVoiceEvents, { id: command.id, event })
      },
      onClose: close => {
        const onNavigate = (_event: unknown, _url: string, sameDocument: boolean, mainFrame: boolean) => {
          if (mainFrame && !sameDocument) close()
        }
        sender.once('destroyed', close)
        sender.once('render-process-gone', close)
        sender.on('did-start-navigation', onNavigate)
        return () => {
          sender.removeListener('destroyed', close)
          sender.removeListener('render-process-gone', close)
          sender.removeListener('did-start-navigation', onNavigate)
        }
      },
    })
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
      function isRealtimePayload(value: unknown): value is { type: 'realtime' } {
        return !!value && typeof value === 'object' && 'type' in value && value.type === 'realtime'
      }
      const handleRealtimePayload = async (payload: object) => {
        const raw = z.object({ command: z.record(z.string(), z.unknown()) }).parse(payload).command
        if (raw.type === 'audio') raw.pcm = Buffer.from(z.string().max(5120).base64().parse(raw.pcm), 'base64')
        const command = realtimeRequest.parse(raw)
        if (command.type === 'available') return { result: Boolean(settings?.SPEECH_API_KEY?.trim()) }
        const streamId = id.parse('streamId' in payload ? payload.streamId : undefined)
        if (closeAtLimit(owner, command.id, streamId)) return { result: true }
        if (!active(owner, command.id)) return { error: { code: 'inactive', message: 'Voice call inactive' } }
        let closeStream: (() => void) | undefined
        let sequence = 0
        await handleRealtime(command, {
          owner, streamId,
          onClose: close => {
            closeStream = close
            return asker.onDetached(close)
          },
          emit: event => {
            if (!authorized() || (event.type !== 'closed' && !active(owner, command.id))) return
            const send = (frame: unknown) => {
              const message = { type: realtimeVoiceEvents, id: command.id, streamId, event: frame, sequence: sequence++ }
              void Promise.resolve(publishEvent(message)).catch(error => { voiceFailure('publish', command.id)('network', error); closeStream?.() })
            }
            if (!('pcm' in event)) return send(event)
            for (let offset = 0; offset < event.pcm.length; offset += voiceCallPcmFrameBytes) {
              const bytes = event.pcm.subarray(offset, offset + voiceCallPcmFrameBytes)
              send({ ...event, pcm: Buffer.from(bytes).toString('base64') })
            }
          },
        })
        return { result: true }
      }
      if (isRealtimePayload(payload)) {
        return handleRealtimePayload(payload)
      }
      const request = requestSchema.safeParse(payload)
      const data = request.success ? request.data : uploadSchema.parse(payload)
      if (data.type === 'available') return { result: true }
      const updateCallState = async (data: Extract<z.infer<typeof requestSchema>, { type: 'state' }>) => {
        if (!data.active && upload?.owner === owner) upload = undefined
        const lifetime = new AbortController()
        const detach = asker.onDetached(() => lifetime.abort())
        try {
          const result = await setState(data, owner, () => authorized() && !lifetime.signal.aborted)
          if (result === true && data.active && lifetime.signal.aborted) {
            void setState({ ...data, active: false }, owner, authorized).catch(() => {})
          }
          return { result }
        } finally { detach() }
      }
      if (data.type === 'state') return updateCallState(data)
      if (data.type === 'cancel') {
        if (upload?.owner === owner && upload.id === data.id) upload = undefined
        cancel(data.id, owner)
        return {}
      }
      if (!active(owner) || data.type === 'transcribe') {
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
