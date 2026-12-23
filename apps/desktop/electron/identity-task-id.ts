import { createHash } from 'node:crypto'
import type { RuntimeAuth } from '@gugu/core'
import { FundingError } from './funding-error'

/** An account whose identity was replaced starts a distinct funding task, keeping the earlier payer and history. */
export function identityFundingTaskId(auth: RuntimeAuth, taskId: string): string {
  let claims: Record<string, unknown> | null
  try { claims = JSON.parse(Buffer.from(auth.accessToken.split('.')[1], 'base64url').toString('utf8')) }
  catch { return taskId } // ordinary legacy principals retain the existing path
  const { app_metadata: metadata, sub } = claims ?? {}
  const generation = metadata && typeof metadata === 'object' ? (metadata as Record<string, unknown>).gugu_identity_generation : undefined
  if (generation === undefined || generation === 0) return taskId
  if (sub !== auth.userId || typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation < 1) throw new FundingError('identity_required')
  return 'gim-' + createHash('sha256').update(JSON.stringify([auth.userId, generation, taskId])).digest('hex')
}
