import { ipcMain, type WebContents } from 'electron'
import { z } from 'zod'
import { streamingAsrChannel } from '../../shared/agent-voice-call'
import { type CallTicket, openRecognition } from './gateway'

const command = z.discriminatedUnion('type', [
  z.object({ type: z.literal('start'), id: z.uuid() }),
  z.object({ type: z.literal('audio'), id: z.uuid(), pcm: z.instanceof(Uint8Array).refine(v => v.length <= 16_000 && v.length % 2 === 0), final: z.boolean() }),
  z.object({ type: z.literal('cancel'), id: z.uuid() }),
])

/** Streamed recognition of one sentence for the window's live call, on the call ticket's ingress socket. */
export function registerStreamingAsr(getWindow: () => WebContents | undefined,
  ticketOf: (sender: WebContents) => CallTicket | undefined, heard: (sender: WebContents) => void) {
  let active: { id: string; sender: WebContents; stream: ReturnType<typeof openRecognition> } | undefined
  ipcMain.handle(streamingAsrChannel, async (event, payload: unknown) => {
    const sender = event.sender
    if (sender !== getWindow() || event.senderFrame?.parent !== null) throw new Error('Streaming recognition unavailable')
    const request = command.parse(payload)
    if (request.type === 'start') {
      const ticket = ticketOf(sender)
      if (!ticket) throw new Error('Streaming recognition unavailable')
      active?.stream.close()
      const onNavigate = (_event: unknown, _url: string, sameDocument: boolean, mainFrame: boolean) => {
        if (mainFrame && !sameDocument) stream.close()
      }
      const close = () => stream.close()
      const stream = openRecognition(ticket, () => {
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
    if (!ticketOf(sender)) { current.stream.close(); throw new Error('Voice call inactive') }
    const result = await current.stream.send(request.pcm, request.final)
    if (result?.text) heard(sender)
    return result
  })
}
