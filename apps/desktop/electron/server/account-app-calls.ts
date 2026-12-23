import { randomUUID } from 'node:crypto'
import type { SharedSshLinks } from '../device-rpc-requester'
import type { AccountProcessHome } from '../../shared/account-process-mode'
import type { AppAccountRequest } from '../session/main/core/apps/app-workspace-account'

// The reverse direction of window-calls: one request on the window's existing local account socket.
// This is never a cloud RPC. Picking a recipient or answering a dialog has no renderer command deadline.
export const ACCOUNT_APP_CALL = 'window.app.call'
export const ACCOUNT_APP_REPLY = 'window.app.reply'

export function callAccountApp(
  links: Pick<SharedSshLinks, 'send' | 'tap'> | null,
  home: AccountProcessHome | null, input: AppAccountRequest,
): Promise<unknown> {
  if (!links || !home?.deviceId || home.down || home.accountId !== input.accountId) {
    return Promise.reject(new Error('No local account link for this App'))
  }
  if (input.kind === 'folder' && input.deviceId !== home.deviceId) return Promise.reject(new Error('This folder is on another computer'))
  const device = home.deviceId
  const id = randomUUID()
  const result = Promise.withResolvers<unknown>()
  const stop = links.tap(device, {
    onClosed: () => result.reject(new Error('The App account disconnected')),
    onMessage: (message) => {
      const reply = (message as { payload?: { type?: string; id?: string; value?: unknown; error?: string } } | null)?.payload
      if (reply?.type !== ACCOUNT_APP_REPLY || reply.id !== id) return
      if (typeof reply.error === 'string') result.reject(new Error(reply.error))
      else result.resolve(reply.value)
    },
  })
  try {
    const payload = { type: ACCOUNT_APP_CALL, id, input }
    if (!links.send(device, { type: 'broadcast', event: 'broadcast', payload })) {
      result.reject(new Error('The local App account link is not open'))
    }
  } catch (error) { result.reject(error) }
  return result.promise.finally(stop)
}

export function answerAccountApp(
  payload: unknown, userId: string, answer: (input: AppAccountRequest) => Promise<unknown>, publish: (payload: unknown) => void,
): void {
  const { id, input } = payload as { id: string; input: AppAccountRequest }
  if (typeof id !== 'string') return
  const reply = { type: ACCOUNT_APP_REPLY, id }
  void Promise.resolve().then(() => {
    if (input?.accountId !== userId) throw new Error('Wrong account for this App')
    return answer(input)
  }).then(
    value => publish({ ...reply, value }),
    (error: unknown) => publish({ ...reply, error: error instanceof Error ? error.message : String(error) }),
  )
}
