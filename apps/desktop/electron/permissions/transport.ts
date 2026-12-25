import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import type { JSONRPCMessage, RequestId } from '@modelcontextprotocol/sdk/types.js'
import type { PermissionCaller } from './operation'
import type { PermissionAttempt, ServicePermissionRuntime } from './runtime'

/** `args` as the tool gets them; `release` once the call is over, for what was made for it alone. */
export interface AdmittedCall { args: unknown; release?: () => Promise<void> }
export type AdmitCall = (tool: string, args: unknown) => Promise<AdmittedCall>
type Call = { controller: AbortController; attempt?: PermissionAttempt; release?: AdmittedCall['release'] }

/**
 * At the authenticated host transport, before SDK dispatch and before its response reaches the harness.
 * Covers registered tools AND custom App/connected-service handlers, including catalog payloads.
 * No SDK private handler tables, second executor, or model-provided identity is needed.
 */
export function permissionTransport(inner: Transport, runtime: ServicePermissionRuntime, caller: PermissionCaller, parent: AbortSignal,
  admit: AdmitCall = async (_tool, args) => ({ args })): Transport {
  const calls = new Map<RequestId, Call>()
  const abort = () => { for (const call of calls.values()) call.controller.abort() }
  const release = (call?: Call) => { void call?.release?.().catch(error => transport.onerror?.(error)) }
  const end = (id: RequestId) => { release(calls.get(id)); calls.delete(id) }
  parent.addEventListener('abort', abort, { once: true })
  const transport: Transport = {
    get sessionId() { return inner.sessionId },
    setProtocolVersion: version => inner.setProtocolVersion?.(version),
    async start() {
      inner.onerror = error => transport.onerror?.(error)
      inner.onclose = () => { abort(); calls.clear(); parent.removeEventListener('abort', abort); transport.onclose?.() }
      inner.onmessage = (message, extra) => {
        if ('method' in message && message.method === 'notifications/cancelled') {
          const params = message.params as { requestId?: RequestId } | undefined
          if (params?.requestId !== undefined) calls.get(params.requestId)?.controller.abort()
        }
        if (!('method' in message) || message.method !== 'tools/call' || !('id' in message)) {
          transport.onmessage?.(message, extra)
          return
        }
        const id = message.id
        if (calls.has(id)) {
          void inner.send({ jsonrpc: '2.0', id, error: { code: -32600, message: 'Duplicate active request ID' } }).catch(error => transport.onerror?.(error))
          return
        }
        const call: Call = { controller: new AbortController() }
        calls.set(id, call)
        if (parent.aborted) call.controller.abort()
        const params = message.params as { name?: unknown; arguments?: unknown } | undefined
        const receive = async () => {
          let admitted: AdmittedCall
          try { admitted = await admit(typeof params?.name === 'string' ? params.name : '', params?.arguments) }
          catch (error) {
            end(id)
            await inner.send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: `error: ${error instanceof Error ? error.message : String(error)}` }], isError: true } })
            return
          }
          call.release = admitted.release
          // A cancelled call may never be answered.
          call.controller.signal.addEventListener('abort', () => release(call), { once: true })
          call.attempt = await runtime.begin(caller, typeof params?.name === 'string' ? params.name : '', params?.arguments, call.controller.signal)
          if (!call.attempt.execute || call.controller.signal.aborted) {
            end(id)
            await inner.send({ jsonrpc: '2.0', id, result: call.controller.signal.aborted
              ? { content: [{ type: 'text', text: 'request_cancelled' }], isError: true } : call.attempt.refusal })
            return
          }
          transport.onmessage?.(admitted.args === params?.arguments ? message : { ...message, params: { ...params, arguments: admitted.args } }, extra)
        }
        void receive().catch(async () => {
          end(id)
          await inner.send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'permission_unavailable' }], isError: true } })
        }).catch(error => transport.onerror?.(error))
      }
      await inner.start()
    },
    async send(message, options) {
      if (!('id' in message) || message.id === undefined || 'method' in message) return inner.send(message, options)
      const call = calls.get(message.id)
      if (!call?.attempt) return inner.send(message, options)
      end(message.id)
      const reply = 'result' in message ? message.result : message.error
      const failed = 'error' in message || (reply as { isError?: boolean } | null | undefined)?.isError === true
      const output = await call.attempt.finish(reply, failed)
      if (('result' in message && output === reply) || ('error' in message && output === message.error)) return inner.send(message, options)
      return inner.send({ jsonrpc: '2.0', id: message.id, result: output } as JSONRPCMessage, options)
    },
    async close() { abort(); parent.removeEventListener('abort', abort); await inner.close() },
  }
  return transport
}
