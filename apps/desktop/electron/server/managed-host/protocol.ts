import { z } from 'zod'
import { anySignal } from '@gugu/core/shared/anySignal'
import { egress, type Egress } from '@gugu/core/shared/egress'

const epoch = z.number().int().nonnegative()
const id = z.string().regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i)
const ttl = z.number().int().positive().max(30_000)
const pairResult = z.object({ device_id: id, team_id: id, epoch })
const lease = z.object({ epoch, ttl_ms: ttl })
const completion = z.object({ epoch, ttl_ms: z.literal(0) })
const command = z.strictObject({
  id, claim_id: id, agent_id: z.string().min(1).max(256),
  kind: z.literal('run'), payload: z.strictObject({ prompt: z.string().min(1) }), ttl_ms: ttl,
})
const claimed = z.object({ epoch, command: command.nullable() })
const handoff = z.strictObject({
  case_id: id, kind: z.enum(['agent', 'device']), id: z.string().min(1).max(256),
  revision: z.number().int().nonnegative(), action: z.enum(['pause', 'assign']),
})
const sync = z.object({ epoch, items: z.array(handoff), paused: z.boolean() })
const result = z.object({ answer: z.string().min(1) })
export const via = z.enum(['ssh', 'tunnel', 'local', 'cloud'])
export const binding = pairResult.extend({ secret: z.string().regex(/^[0-9a-f]{64}$/) })
export type Binding = z.infer<typeof binding>
export type Command = z.infer<typeof command>
export type Delivery = { ok: true; answer: string } | { ok: false }
export type Protocol = ReturnType<typeof hostProtocol>
export class Unavailable extends Error {}
export class Refused extends Error {}

// Never include the server's message, request body or parsing error in a diagnostic. These responses
// may contain a prompt, a pairing code, a Postgres DETAIL or the final answer.
function read<T>(format: z.ZodType<T>, value: unknown): T {
  const parsed = format.safeParse(value)
  if (!parsed.success) throw new Refused('Unexpected host response')
  return parsed.data
}

export function backendAddress(base: string): string {
  const url = new URL(base)
  if (url.username || url.password || url.search || url.hash ||
      !(url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname)))) {
    throw new Refused('A secure backend is required')
  }
  return url.href.replace(/\/+$/, '')
}

/** The public key identifies the installation. Only the machine's secret authorizes a lease.
 * No account session, client-chosen prompt, file or tool specification crosses this boundary. */
export function hostProtocol(base: string, anonKey: string, schema: string, network: Pick<Egress, 'fetch'> = egress) {
  const root = backendAddress(base)
  async function post(action: 'pair' | 'sync' | 'ack' | 'claim' | 'renew' | 'complete' | 'inference', input: object, signal: AbortSignal) {
    const inference = action === 'inference'
    const url = root + (inference ? '/functions/v1/managed-inference' : '/rest/v1/rpc/managed_host')
    const headers: Record<string, string> = {
      apikey: anonKey, authorization: `Bearer ${anonKey}`, 'content-type': 'application/json',
    }
    if (!inference) headers['content-profile'] = schema
    const deadline = anySignal([signal, AbortSignal.timeout(inference ? 300_000 : 9_000)])
    let response: Response
    try {
      response = await network.fetch(url, {
        signal: deadline, timeoutMs: 0, method: 'POST', cache: 'no-store', credentials: 'omit', redirect: 'error',
        headers, body: JSON.stringify(inference ? input : { p_action: action, p_input: input }),
      })
    } catch {
      throw new Unavailable()
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      if (response.status === 429 || response.status === 408 || response.status >= 500) throw new Unavailable()
      throw new Refused('Host authorization refused')
    }
    try {
      const body: unknown = await response.json()
      deadline.throwIfAborted()
      return body
    } catch {
      throw new Unavailable()
    }
  }
  const device = (record: Binding) => ({ device_id: record.device_id, secret: record.secret, epoch: record.epoch })
  const claim = (record: Binding, task: Command) => ({ ...device(record), id: task.id, claim_id: task.claim_id })
  return {
    async pair(input: { secret: string; code: string; machine_id: string; hostname?: string; platform?: string; via: z.infer<typeof via>; label: string }, signal: AbortSignal) {
      return read(pairResult, await post('pair', { ...input, isolated: true }, signal))
    },
    async sync(record: Binding, signal: AbortSignal) {
      const reply = read(sync, await post('sync', device(record), signal))
      if (reply.epoch < record.epoch || reply.items.some(item => item.kind === 'device' && item.id !== record.device_id)) {
        throw new Refused('Unexpected host handoff')
      }
      return reply
    },
    async ack(record: Binding, item: z.infer<typeof handoff>, signal: AbortSignal) {
      const { case_id, kind, id, revision } = item
      const reply = read(z.object({ epoch }), await post('ack', { ...device(record), case_id, kind, id, revision }, signal))
      if (reply.epoch !== record.epoch) throw new Unavailable()
    },
    async claim(record: Binding, signal: AbortSignal) {
      const reply = read(claimed, await post('claim', device(record), signal))
      if (reply.epoch < record.epoch) throw new Refused('Stale host epoch')
      return reply
    },
    async renew(record: Binding, task: Command, signal: AbortSignal) {
      const reply = read(lease, await post('renew', claim(record, task), signal))
      if (reply.epoch !== record.epoch) throw new Refused('Lease revoked')
      return reply.ttl_ms
    },
    async infer(record: Binding, task: Command, signal: AbortSignal) {
      return read(result, await post('inference', claim(record, task), signal)).answer
    },
    async complete(record: Binding, task: Command, delivery: Delivery, signal: AbortSignal) {
      const reply = read(completion, await post('complete', { ...claim(record, task), ...delivery }, signal))
      if (reply.epoch !== record.epoch) throw new Refused('Lease revoked')
    },
  }
}
