import { voiceFailure } from './diagnostics'
import { randomUUID } from 'node:crypto'
import { ipcMain, type WebContents } from 'electron'
import { z } from 'zod'
import { egress } from '@gugu/core/shared/egress'
import { streamingAsrChannel } from '../../shared/agent-voice-call'
import { asrFrame, asrResult } from './doubao-protocol'

const command = z.discriminatedUnion('type', [
  z.object({ type: z.literal('start'), id: z.uuid() }),
  z.object({ type: z.literal('audio'), id: z.uuid(), pcm: z.instanceof(Uint8Array).refine(v => v.length <= 16_000 && v.length % 2 === 0), final: z.boolean() }),
  z.object({ type: z.literal('cancel'), id: z.uuid() }),
])

function openRecognition(headers: Record<string, string>, resourceId: string, onDispose: () => void) {
  const socket = egress.webSocket('wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_async', {
    headers: { ...headers, 'X-Api-Resource-Id': resourceId, 'X-Api-Connect-Id': randomUUID(), 'X-Api-Request-Id': randomUUID(), 'X-Api-Sequence': '-1' },
  })
  const ready = Promise.withResolvers<void>()
  const result = Promise.withResolvers<string>()
  void ready.promise.catch(() => {})
  void result.promise.catch(() => {})
  let finished = false
  let disposed = false
  const warn = voiceFailure('streaming-asr')
  function timedOut() { warn('timeout'); close() }
  function disconnected() { if (!disposed) warn('network'); close() }
  let timeout = setTimeout(timedOut, 180_000)
  function close() {
    if (disposed) return
    disposed = true
    clearTimeout(timeout)
    ready.reject(new Error('Streaming recognition unavailable'))
    result.reject(new Error('Streaming recognition interrupted'))
    socket.close()
    onDispose()
  }
  socket.addEventListener('open', () => {
    try {
      const config = { user: { uid: 'gugu-voice-call' }, audio: { format: 'pcm', rate: 16000, bits: 16, channel: 1 },
        request: { model_name: 'bigmodel', enable_itn: true, enable_punc: true, result_type: 'full' } }
      socket.send(Uint8Array.from(asrFrame(1, false, Buffer.from(JSON.stringify(config)))))
      ready.resolve()
    } catch (error) { warn('network', error); close() }
  })
  socket.addEventListener('error', disconnected)
  socket.addEventListener('close', disconnected)
  socket.addEventListener('message', ({ data }) => {
    try {
      if (!(data instanceof ArrayBuffer)) throw new Error('Invalid streaming recognition frame')
      const update = asrResult(Buffer.from(data), 512_000)
      if (update.text.length > 32_000) throw new Error('Streaming recognition result too large')
      if (finished && update.last) { result.resolve(update.text.trim()); close() }
    } catch (error) { warn('protocol', error); close() }
  })
  return { close, async send(pcm: Uint8Array, final: boolean) {
    await ready.promise
    if (disposed || finished || socket.bufferedAmount > 64_000) { close(); throw new Error('Streaming recognition unavailable') }
    finished = final
    try { socket.send(Uint8Array.from(asrFrame(2, final, Buffer.from(pcm)))) }
    catch (error) { warn('network', error); close(); throw new Error('Streaming recognition unavailable') }
    if (!final) return undefined
    clearTimeout(timeout)
    timeout = setTimeout(timedOut, 8_000)
    return { text: await result.promise }
  } }
}

export function registerStreamingAsr(getWindow: () => WebContents | undefined,
  headers: Record<string, string> | null, resourceId: string, isCalling: (sender: WebContents) => boolean, heard: (sender: WebContents) => void) {
  let active: { id: string; sender: WebContents; stream: ReturnType<typeof openRecognition> } | undefined
  ipcMain.handle(streamingAsrChannel, async (event, payload: unknown) => {
    const sender = event.sender
    if (sender !== getWindow() || event.senderFrame?.parent !== null) throw new Error('Streaming recognition unavailable')
    const request = command.parse(payload)
    if (request.type === 'start') {
      if (!headers || !isCalling(sender)) throw new Error('Streaming recognition unavailable')
      active?.stream.close()
      const onNavigate = (_event: unknown, _url: string, sameDocument: boolean, mainFrame: boolean) => {
        if (mainFrame && !sameDocument) stream.close()
      }
      const close = () => stream.close()
      const stream = openRecognition(headers, resourceId, () => {
        if (active?.stream === stream) active = undefined
        sender.removeListener('did-start-navigation', onNavigate)
        sender.removeListener('destroyed', close)
        sender.removeListener('render-process-gone', close)
      })
      active = { id: request.id, sender, stream }
      sender.on('did-start-navigation', onNavigate)
      sender.once('destroyed', close)
      sender.once('render-process-gone', close)
      return
    }
    const current = active
    if (current?.id !== request.id || current.sender !== sender) {
      if (request.type === 'cancel') return
      throw new Error('Streaming recognition unavailable')
    }
    if (request.type === 'cancel') return current.stream.close()
    if (!isCalling(sender)) { current.stream.close(); throw new Error('Voice call inactive') }
    const result = await current.stream.send(request.pcm, request.final)
    if (result?.text) heard(sender)
    return result
  })
}
