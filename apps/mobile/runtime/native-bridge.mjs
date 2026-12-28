import { randomUUID } from 'node:crypto'
import { phoneText } from './phone-text.mjs'

/** Correlation lives in this process; unknown and late responses cannot complete another tool. */
export function createNativeBridge(emit, { timeoutMs = 30_000 } = {}) {
  const pending = new Map()
  const call = (name, args, signal, context = {}) => new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason ?? new Error(phoneText().taskCancelled)); return }
    const id = randomUUID()
    const settle = (error, result) => {
      if (!pending.delete(id)) return
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      if (error) reject(error)
      else resolve(result)
    }
    const abort = () => settle(signal.reason ?? new Error(phoneText().taskCancelled))
    const timer = setTimeout(() => settle(Object.assign(new Error('The phone tool did not return in time'), name === 'phone.native' ? { code: 'execution_unknown' } : {})), name === 'phone.native' ? Math.max(timeoutMs, 180_000) : timeoutMs)
    timer.unref?.()
    pending.set(id, { settle, context, name })
    signal?.addEventListener('abort', abort, { once: true })
    emit({ type: 'native_tool', id, name, args, ...context })
  })
  return {
    call,
    resolve(command) {
      const task = pending.get(command.id)
      if (!task) return false
      if (command.ownerId && task.context.ownerId && command.ownerId !== task.context.ownerId) return false
      if (command.sessionId && task.context.sessionId && command.sessionId !== task.context.sessionId) return false
      task.settle(null, command.result)
      return true
    },
    close() { for (const task of [...pending.values()]) task.settle(Object.assign(new Error('The phone runtime has closed'), task.name === 'phone.native' ? { code: 'execution_unknown' } : {})) },
  }
}
