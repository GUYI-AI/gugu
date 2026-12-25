import { afterEach, expect, it, vi } from 'vitest'
import type { Device } from '@gugu/core/shared/types/chat'
import { i18n } from '@/i18n/runtime'
import { readIsPhoneAgent } from '@/lib/agents/readIsPhoneAgent'
import type { AccountImRepository } from '@/lib/imRepository'
import { ownedAgentConversation } from '@/lib/ownedAgentConversation'
import { messageForUser } from '@/lib/userFacingError'
import { publishDirectoryDevices } from '@/session/renderer/lib/remote-sessions/session-directory'
import { device } from '../../../support/testHarness'

const profiles = vi.hoisted(() => ({ value: {} as Record<string, { device_id: string | null }> }))
vi.mock('@/lib/identityDirectoryBridge', async original => ({
  ...(await original<typeof import('@/lib/identityDirectoryBridge')>()),
  readIdentityDirectoryBridge: () => ({ getProfiles: () => profiles.value }),
}))
const read = vi.hoisted(() => vi.fn())
vi.mock('@/lib/account/readPeopleInto', () => ({ readPeopleInto: read }))

const phone: Device = { ...device('old-phone', []), capabilities: { ...device('old-phone', []).capabilities, host_kind: 'phone' } }
const failure = (agentId: string) => ownedAgentConversation(agentId, {
  rows: [], localContext: async () => null, onPhone: () => readIsPhoneAgent(agentId, async () => ({}) as AccountImRepository),
}).then(() => { throw new Error('expected no conversation') }, messageForUser)

const language = i18n.language
afterEach(async () => { publishDirectoryDevices([]); profiles.value = {}; read.mockReset(); await i18n.changeLanguage(language) })

it.each([
  ['zh-CN', '这段对话只保存在手机本地，这里没有找到记录，无法查看。', '没有找到这段对话的记录，无法查看。'],
  ['en-US', 'This conversation was kept only on the phone. No record was found here, so it cannot be viewed.', 'No record of this conversation was found, so it cannot be viewed.'],
] as const)('says in %s why an agent with no conversation record does not open', async (locale, onPhone, elsewhere) => {
  await i18n.changeLanguage(locale)
  publishDirectoryDevices([phone, device('computer', [])])
  profiles.value = { retired: { device_id: 'old-phone' }, desk: { device_id: 'computer' } }
  expect(await failure('retired')).toBe(onPhone)
  expect(await failure('desk')).toBe(elsewhere)
  expect(read).not.toHaveBeenCalled()
})

it('reads the agent\'s device when a fresh install has not read it yet', async () => {
  await i18n.changeLanguage('zh-CN')
  publishDirectoryDevices([phone])
  read.mockResolvedValueOnce([{ id: 'retired', device_id: 'old-phone' }])
  expect(await failure('retired')).toBe('这段对话只保存在手机本地，这里没有找到记录，无法查看。')
  read.mockRejectedValueOnce(new Error('offline'))
  expect(await failure('retired')).toBe('没有找到这段对话的记录，无法查看。')
})
