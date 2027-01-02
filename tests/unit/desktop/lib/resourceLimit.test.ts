import { expect, it, vi } from 'vitest'
import { resourceLimitMessage } from '@gugu/core/cloud/resourceLimit'
import { machineLimitMessage, machineLimitRefusalFromError, parseMachineLimitRefusal } from '@gugu/core/cloud/machineLimit'
import { provisionOwnedAgent, provisionSessionpageAgentOneTrip } from '@gugu/core/cloud/ownedAgent'
import { attachmentRequest, AttachmentsError, retryableAttachmentError } from '@gugu/core/cloud/attachmentsApi'
import { transferRefusalCode, transferRefusalReason } from '@gugu/core/cloud/transferBudget'
import { fileReadError, fileReadFailure } from '@gugu/core/shared/fileResolver'
import { messageForUser } from '@/lib/userFacingError'
import { fileLimitNotice } from '@/lib/files/fileLimitNotice'
import { chatSendFailureReason } from '@/components/chat/chatSendFailureNotice'
import { uploadFailureReason } from '@/components/chat/uploadFailureReason'
import { bridgeFailure } from '@/session/shared/extensions/bridge-protocol'
import { i18n } from '@/i18n/runtime'
import { cliText } from '../../../../apps/desktop/electron/server/cli-text'
import { machineLimitFromLoginError } from '../../../../apps/desktop/electron/server/ssh-install/logic'

const t = i18n.getFixedT(null, 'messaging') as unknown as Parameters<typeof chatSendFailureReason>[1]
const fallback = 'operation failed'
const caller = { supabaseUrl: 'https://example.invalid', anonKey: '', accessToken: '', deviceId: 'fixture', displayName: 'Example', agentType: 'codex' as const }

it.each([
  '好友已到上限（17/17）。请移除不再联系的好友。',
  '你的文件存储已用 17 B，上限 17 B。请清理文件或联系团队管理员调整上限。',
  '部门文件存储已用 13 GB，上限 13 GB。已有文件可以继续查看。请联系团队管理员。',
  '本群文件存储已用 19 B，上限 19 B。请清理群文件或联系团队管理员调整上限。',
  '群成员已到上限（31/31）。请联系群管理员调整人数或腾出名额。',
  '群内智能体已用 13，上限 11。请移出不用的智能体。',
  '群机器人已到上限（7/7）。请移出不用的机器人。',
  '群人数设置为 91，上限 71。请调低人数。',
  '我是群主的群已到上限（13/13）。请解散不用的群。',
  '对方好友已到上限，暂时无法添加。',
  '智能体 39 个，上限 33 个。已有的照常用，暂时不能新建。',
])('preserves a refusal without returning SQL diagnostics: %s', message => {
  const denial = { hint: 'resource_limit', message, details: 'owner-private', code: '23514' }
  expect(messageForUser(new Error('wrapper', { cause: denial }), { fallback })).toBe(message)
  expect(messageForUser(`Error invoking remote method 'restore': Error: ${message}`, { fallback })).toBe(message)
})

// A capped plan follows a full group's refusal with who has no cap. These are the sentences as the database raises
// them, with the hint a direct call keeps and without it, as IPC and a stored failure keep them.
it.each(['群主是 Pro 会员及以上时不限。', '付费团队版不限。'].flatMap(advice => [
  '群已满（200/200）。移除成员后再添加。' + advice,
  '群已满（200/200）。请联系群管理员。' + advice,
  '群里有 201 人，上限 200 人。已在群里的不受影响，暂时不能再加。' + advice,
  '群机器人已到上限（10/10）。请移出不用的机器人。' + advice,
  '群机器人已用 11，上限 10。请移出不用的机器人。' + advice,
]))('keeps the plan’s advice after a full group’s refusal: %s', message => {
  expect(messageForUser({ hint: 'resource_limit', message, code: '23514' }, { fallback })).toBe(message)
  expect(resourceLimitMessage(`Error invoking remote method 'invite': Error: ${message}`)).toBe(message)
  expect(resourceLimitMessage(message + 'https://example.invalid。')).toBeNull()
})

it('treats a full department storage as a file refusal, like every other storage', () => {
  const line = '部门文件存储已用 13 GB，上限 13 GB。已有文件可以继续查看。请联系团队管理员。'
  expect(fileLimitNotice('send', 'a.txt', line)).not.toBeNull()
})

it('only accepts the public refusal grammar and bounds cyclic causes', () => {
  const line = '好友已到上限（17/17）。请移除不再联系的好友。'
  for (const message of ['request failed', line + '\nstack', line + 'https://example.invalid。', line + '/Users/private。', line + 'Bearer abc。']) {
    const error = { message, hint: 'resource_limit' }
    expect(resourceLimitMessage(error)).toBeNull()
    expect(messageForUser(error, { fallback })).toBe(fallback)
  }
  const error: { cause?: unknown } = {}
  error.cause = error
  expect(resourceLimitMessage(error)).toBeNull()
  expect(messageForUser(new Error('DEVICE_LIMIT_REACHED: {"machines":["private"]}'), { fallback })).toBe(fallback)
})

it('keeps a pooled machine count and action through the heartbeat, SSH and CLI without exposing labels', () => {
  const message = '团队远程隧道接入已到上限（17/17）。请改用 SSH 或移除不用的隧道。'
  const wire = { message, limit: 'tunnel', used: 17, max: 17, via: 'tunnel', machine_id: 'new',
    machines: [{ machine_id: 'local', label: 'private', device_ids: ['fixture'] }] }
  const error = { message: 'DEVICE_LIMIT_REACHED: ' + JSON.stringify(wire) }
  const refusal = machineLimitRefusalFromError(error)
  expect(refusal).toEqual(wire)
  expect(machineLimitFromLoginError('machine_limit ' + JSON.stringify(wire))?.refusal).toEqual(wire)
  expect(messageForUser(error, { fallback })).toBe(message)
  expect(machineLimitMessage(refusal)).toBe(message)
  expect(cliText({ LANG: 'zh_CN' }).login.machineLimit(refusal)).toBe(message)
  expect(parseMachineLimitRefusal({ ...wire, message: 'diagnostic' })?.message).toBeUndefined()
})

it('retains the typed refusal for a new agent, without the HTTP wrapper or metadata', async () => {
  const message = '团队智能体已到上限（19/19）。归档不用的就能再建。'
  const fetchImpl = async () => Response.json({ code: '23514', message, hint: 'resource_limit', details: 'private' }, { status: 400 })
  await expect(provisionSessionpageAgentOneTrip({ ...caller, agentId: 'new', nameMode: 'explicit', fetchImpl }))
    .rejects.toMatchObject({ name: 'ProvisionRefusedError', status: 400, code: '23514', message })
  await expect(provisionOwnedAgent({ ...caller, avatar: null, fetchImpl })).rejects.toMatchObject({ message })
})

it.each([
  ['too_large', 413, '单个文件大小为 71 MB，上限 37 MB。请压缩或拆分后上传。'],
  ['account_storage_full', 429, '团队文件存储已到上限（11 GB/11 GB）。请清理不用的文件再上传。'],
  ['account_download_full', 429, '本月下载已用 91 MB，上限 97 MB。请在下月 1 日 00:00 UTC 后下载。'],
] as const)('keeps %s from the actual attachment request through IPC and a persisted upload', async (code, status, message) => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ error: code, message }, { status }))
  const route = code === 'account_download_full' ? 'file-download' : 'declare'
  const error = await attachmentRequest({ ...caller, token: '', fetch }, route, {}).catch((cause: unknown) => cause)
  expect(error).toBeInstanceOf(AttachmentsError)
  expect(fetch).toHaveBeenCalledOnce()
  expect(retryableAttachmentError(error)).toBe(false)
  const wrapped = new Error('wrapper', { cause: fileReadError(fileReadFailure(error)) })
  expect(messageForUser(wrapped, { fallback })).toBe(message)
  expect(transferRefusalCode({ hint: 'file_transfer_' + code, code: 'P0001' })).toBe(code)
  expect(chatSendFailureReason(error, t)).toBe(message)
  expect(uploadFailureReason(transferRefusalReason(wrapped) ?? undefined, t)).toBe(message)
  expect(bridgeFailure(error).message).toBe(message)
})

it('keeps the shared refusal intact and shows the monthly reset in the receiving device’s local time', () => {
  for (const message of [
    '数字员工已到上限（17/17）。归档不用的就能再建。',
    '群已满（4/4）。移除成员，或调高成员上限。',
    '群里有 7 人，上限 4 人。已在群里的不受影响，暂时不能再加。',
    '好友 7 个，上限 4 个。已有的照常联系。先删除不常联系的再添加。',
    '接入设备 6 台，上限 4 台。已接的照常用，暂时不能再加。移除不用的设备。',
    '文件 71 MB，单个文件最大 37 MB。请压缩或拆分后上传。',
    '你的文件存储已满（19 GB/19 GB），暂时传不了新文件。请清理不用的文件再上传。',
  ]) expect(resourceLimitMessage(message)).toBe(message)
  const instant = '2032-01-01T00:00:00Z'
  const message = '本月下载已用完（17 GB/17 GB），' + instant + ' 恢复。'
  const date = new Date(instant)
  const pad = (n: number) => String(n).padStart(2, '0')
  const local = (date.getMonth() + 1) + '月' + date.getDate() + '日 ' + pad(date.getHours()) + ':' + pad(date.getMinutes())
  expect(resourceLimitMessage(message)).toBe(message.replace(instant, local))
  expect(resourceLimitMessage(resourceLimitMessage(message))).toBe(message.replace(instant, local))
  expect(resourceLimitMessage(message.replace('01-01T', '13-01T'))).toBeNull()
})
