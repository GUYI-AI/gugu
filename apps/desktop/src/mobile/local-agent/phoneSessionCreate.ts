import type { SessionpageSessionCreateRequest } from '@gugu/session-core/session-record/contract'
import { sessionFlowText } from '@/components/session-watch/session-flow-catalog'

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
const key = (ownerId: string, deviceId: string) => `gugu:phone-session-create:v1:${ownerId}:${deviceId}`

/** A lost creation reply must reuse the same intent, even after leaving the shared composer. */
export function readPhoneSessionCreate(ownerId: string, deviceId: string, storage: StorageLike = window.localStorage): SessionpageSessionCreateRequest | null {
  const raw = storage.getItem(key(ownerId, deviceId))
  if (!raw) return null
  let request: SessionpageSessionCreateRequest
  try {
    request = JSON.parse(raw) as SessionpageSessionCreateRequest
  } catch {
    // 值坏了(手改/跨版本脏数据)按同一条「记录不完整」处理,❌ 漏出原生 SyntaxError。
    throw new Error(sessionFlowText('errors.createRecordIncomplete'))
  }
  const resident = request.resident === true && request.prompt === '' && request.title?.trim()
  if (!request.clientRequestId || (!resident && !request.prompt?.trim() && !request.fileNames?.length) || request.harness !== 'pi') throw new Error(sessionFlowText('errors.createRecordIncomplete'))
  return request
}

export function rememberPhoneSessionCreate(ownerId: string, deviceId: string, request: SessionpageSessionCreateRequest, storage: StorageLike = window.localStorage): void {
  const existing = readPhoneSessionCreate(ownerId, deviceId, storage)
  if (existing && JSON.stringify(existing) !== JSON.stringify(request)) throw new Error(sessionFlowText('errors.createPending'))
  storage.setItem(key(ownerId, deviceId), JSON.stringify(request))
}

export function forgetPhoneSessionCreate(ownerId: string, deviceId: string, request: SessionpageSessionCreateRequest, storage: StorageLike = window.localStorage): void {
  const existing = readPhoneSessionCreate(ownerId, deviceId, storage)
  if (existing?.clientRequestId !== request.clientRequestId) throw new Error(sessionFlowText('errors.createRecordChanged'))
  storage.removeItem(key(ownerId, deviceId))
}
