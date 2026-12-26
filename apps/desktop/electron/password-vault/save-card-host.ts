import { z } from 'zod'
import type { PasswordItem, PasswordUiCommand, PasswordUiReply } from '@gugu/core/shared/passwordBetaProtocol'
import { openPasswordCard, sealPasswordCard } from '@gugu/core/shared/passwordCardCipher'
import type { BetaPasswordSaves } from './beta-save'

const field = z.strictObject({ id: z.string().uuid(), name: z.string().trim().min(1).max(200), value: z.string().max(65536), secret: z.boolean().optional() })
const reference = z.strictObject({ id: z.string().uuid(), version: z.number().int().positive(), epoch: z.string().min(1).max(200) })
const commandSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('snapshot') }),
  z.strictObject({ type: z.literal('save-draft'), requestId: z.string().uuid() }),
  z.strictObject({ type: z.literal('reject-save'), requestId: z.string().uuid() }),
  z.strictObject({ type: z.literal('save'), requestId: z.string().uuid(), origin: z.string().url(), name: z.string().max(200).optional(),
    account: z.string().max(4096), accountSecret: z.boolean().optional(), password: z.string().max(65536), fields: z.array(field).max(64),
    sites: z.array(z.string().url()).max(64).optional(), reference: reference.optional() }),
])
const envelope = z.strictObject({ requestId: z.string().uuid(), sealed: z.string().min(1).max(8_000_000) })
const openedSchema = z.strictObject({ requestId: z.string().uuid(), nonce: z.string().uuid(), replyKey: z.string().regex(/^[A-Za-z0-9+/]{43}=$/), command: commandSchema })

function scopedSaveReply(reply: PasswordUiReply, pending: ReturnType<BetaPasswordSaves['card']>, requestId: string): PasswordUiReply {
  // A remote card cannot enumerate the vault, manage grants or reveal a stored secret.
  return reply.ok ? { ok: true, snapshot: { items: reply.snapshot.items.filter(item => item.reference.id === pending.view.credentialId),
    approvals: [], saves: reply.snapshot.saves.filter(request => request.requestId === requestId), outcomes: reply.snapshot.outcomes?.filter(outcome => outcome.requestId === requestId) }, ...(reply.draft ? { draft: reply.draft } : {}) } : reply
}

function saveCardCommand(opened: z.infer<typeof openedSchema>, requestId: string, pending: ReturnType<BetaPasswordSaves['card']>) {
  const command = opened.command
  if (opened.requestId !== requestId || command.type !== 'snapshot' && command.requestId !== requestId) throw new Error('unavailable')
  if (command.type === 'save' && (command.origin !== pending.view.origin || command.reference?.id !== pending.view.credentialId)) throw new Error('unavailable')
  if (pending.result !== 'pending' && command.type !== 'snapshot') throw new Error('unavailable')
  return command
}

type SaveCardAccount = { saves: BetaPasswordSaves; items(): Promise<PasswordItem[]>; invoke(command: PasswordUiCommand): Promise<PasswordUiReply> }
/**
 * Person card endpoint, separate from the Agent tools. Every command is scoped to one still-pending request.
 * `within`: one operation for the asking account only (the vault's admission, beta-host accounts.use); refused for any other.
 */
export const passwordCardUnavailable = () => ({ error: { code: 'PASSWORD_CARD_UNAVAILABLE', message: '保存卡暂时无法读取，请稍后重试。' } })
type SaveCardReply = { result: { sealed: string }; error?: undefined } | { result?: undefined; error: { code: string; message: string } }
export function passwordSaveCardHandler(within: <R>(owner: string, operation: (value: SaveCardAccount) => Promise<R>) => Promise<R>) {
  return async (payload: unknown, ctx: { request: { user_id: string } }): Promise<SaveCardReply> => {
    try {
      return await within(ctx.request.user_id, async (value): Promise<SaveCardReply> => {
        const input = envelope.parse(payload), pending = value.saves.card(input.requestId)
        const opened = openedSchema.parse(await openPasswordCard(pending.key, input.sealed))
        const command = saveCardCommand(opened, input.requestId, pending)
        let reply: PasswordUiReply
        if (command.type === 'save') reply = await value.invoke(command)
        else {
          if (command.type === 'reject-save') value.saves.reject(input.requestId)
          // A new proposal has no stored credential to read. Its draft must not depend on opening the vault.
          const items = pending.result === 'pending' && pending.view.credentialId ? (await value.items()).filter(item => item.reference.id === pending.view.credentialId) : []
          if (pending.result === 'pending' && pending.view.credentialId && !items.length) throw new Error('unavailable')
          reply = { ok: true, snapshot: { items, approvals: [], saves: value.saves.pending(), outcomes: value.saves.outcomes() },
            ...(command.type === 'save-draft' ? { draft: value.saves.draft(input.requestId) } : {}) }
        }
        const scoped = scopedSaveReply(reply, pending, input.requestId)
        return { result: { sealed: await sealPasswordCard(opened.replyKey, { requestId: input.requestId, nonce: opened.nonce, reply: scoped }) } }
      })
    } catch { return passwordCardUnavailable() }
  }
}
