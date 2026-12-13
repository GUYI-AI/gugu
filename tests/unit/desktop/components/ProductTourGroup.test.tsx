// @vitest-environment jsdom
import { act, useContext } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import type { GroupCollabSnapshot, MessageItem } from '@gugu/core/shared/types/chat'
import { createReactHarness, message } from '../../../support/testHarness'

const host = vi.hoisted(() => ({
  turns: [] as TranscriptTurn[],
  devices: [] as { device_id: string; is_online: boolean }[],
  watch: vi.fn(),
}))
vi.mock('@/components/session-watch/useAgentWatchSession', () => ({
  useAgentWatchSession: (...args: unknown[]) => { host.watch(...args); return { timeline: { turns: host.turns } } },
}))
vi.mock('@/store/devicesContext', () => ({ useDevicesStore: () => ({ devices: host.devices }) }))
vi.mock('@/store/thisDevice', () => ({ useThisDeviceId: () => 'local' }))
vi.mock('@/lib/avatarIdentity', () => ({ useAvatarIdentity: () => ({ display_name: 'Agent renamed' }) }))
vi.mock('@/lib/billing/creditExhaustion', () => ({
  creditExhaustionPrompt: () => ({ text: '积分已用完，充值后继续', action: { label: '充值', onClick: vi.fn() } }),
}))
vi.mock('@renderer/localization/locale-store', () => ({
  translateSessionMessage: (key: string) => key === 'transcript.waitingHostOffline' ? '设备离线' : key,
}))

import { TourCardFailure } from '../../../../apps/desktop/src/components/chat/ComposerCardView'
import { ProductTourGroup } from '../../../../apps/desktop/src/components/productTour/ProductTourGroup'
import { ProductTourCardResult, prepareProductTourTask, productTourTaskCreated, readProductTourTask, shouldOpenGroupCreation } from '../../../../apps/desktop/src/lib/productTourTask'
import { readComposerVerb, setComposerVerb } from '../../../../apps/desktop/src/lib/composerVerbBridge'

const chatId = '00000000-0000-4000-8000-0000000000a1'
const cardId = '00000000-0000-4000-8000-0000000000f1'
const unrelatedId = '00000000-0000-4000-8000-0000000000f2'
const launch = { cardId, sessionId: 'new-session' }
const roster = (humans: string[], agents: string[] = []) => ({
  humans: humans.map(id => ({ id })), agents: agents.map(id => ({ id })), sessions: [],
}) as unknown as GroupCollabSnapshot
const sole = roster(['owner'])
const card = (deviceId = 'local') => message({ id: cardId, chat_id: chatId, is_mine: true, content_type: 'card',
  content: JSON.stringify({ v: 1, type: 'task', text: 'Make a README', agentUserId: 'exact-agent', agentName: 'At birth',
    sessionId: launch.sessionId, projectId: 'project', deviceId, machineLabel: 'Machine' }) })
const reply = (sender_user_id = 'exact-agent', reply_to_message_id = cardId) =>
  message({ id: 'reply', chat_id: chatId, sender_user_id, reply_to_message_id, content_type: 'text', content: 'Here is the result' })
const quotaTurn = (inputId: string): TranscriptTurn => ({
  id: 'turn', seq: 0, initiator: 'agent', startedAt: 1000, endedAt: 2000,
  outcome: { kind: 'error', reason: 'prompt_failed', said: '咕咕积分用完了。' },
  items: [{ kind: 'message', id: 'entry', seq: 0, role: 'user', at: 1000, text: renderDeliveryEnvelope({
    route: 'chat', from: 'Owner', fromId: 'user:owner', at: '2026-12-10T00:00:00.000Z',
    chat: chatId, chatKind: 'group', messageId: `msg:${inputId}`, content: 'Make a README',
  }) }],
})

let cleanup: (() => void) | undefined
beforeEach(() => { host.turns = []; host.devices = []; host.watch.mockClear() })
afterEach(() => { cleanup?.(); cleanup = undefined; setComposerVerb(chatId, null) })

async function mount(roster: GroupCollabSnapshot, members: string[], messages: MessageItem[]) {
  const h = createReactHarness()
  function Probe() {
    const current = useContext(ProductTourCardResult)
    return <div>{current?.failure ?? current?.replyId ?? 'waiting'}</div>
  }
  const draw = async (messages: MessageItem[]) => h.render(<ProductTourGroup chatId={chatId} name="A group" userId="owner" members={members} roster={roster} messages={messages}><Probe /></ProductTourGroup>)
  await draw(messages)
  return { ...h, draw }
}

describe('first agent birth card', () => {
  it('uses quiet offline ink and an underlined recharge action that inherits its row ink', async () => {
    const h = createReactHarness()
    try {
      await h.render(<><TourCardFailure text="Offline" offline /><TourCardFailure text="积分已用完，充值后继续" recharge /></>)
      const [offline, quota] = h.container.querySelectorAll<HTMLElement>('[data-tour-card-failure]')
      expect(offline?.classList.contains('product-tour-card-failure')).toBe(true)
      expect(offline?.hasAttribute('data-offline')).toBe(true)
      expect(offline?.querySelector('button')).toBeNull()
      expect(quota?.classList.contains('product-tour-card-failure')).toBe(true)
      expect(quota?.hasAttribute('data-offline')).toBe(false)
      const action = quota?.querySelector('button')
      expect(action?.textContent).toBe('充值')
      expect(action?.parentElement).toBe(quota)
    } finally { h.cleanup() }
  })

  it('uses both resolved membership and roster; never takes a regular conversation’s composer', async () => {
    expect(shouldOpenGroupCreation('owner', ['owner'], sole)).toBe(true)
    expect(shouldOpenGroupCreation('owner', ['owner', 'other'], sole)).toBe(false)
    expect(shouldOpenGroupCreation('owner', ['owner'], roster(['owner', 'other']))).toBe(false)
    expect(shouldOpenGroupCreation('owner', ['owner'], roster(['owner'], ['agent']))).toBe(false)
    const h = await mount(sole, ['owner'], [])
    try {
      expect(readComposerVerb(chatId)).toBe('task')
      expect(readProductTourTask(chatId)).toBeUndefined()
      await act(async () => setComposerVerb(chatId, null))
      await h.draw([])
      expect(readComposerVerb(chatId)).toBeNull()
    } finally { h.cleanup() }
  })

  it('does not follow an existing agent or a group with another person', async () => {
    for (const model of [roster(['owner', 'other']), roster(['owner'], ['agent'])]) {
      const h = await mount(model, ['owner'], [])
      try { expect(readComposerVerb(chatId)).toBeNull() } finally { h.cleanup() }
    }
  })

  it('waits for the same card id, session, author and actual quoted reply', async () => {
    cleanup = prepareProductTourTask({ chatId, prompt: 'Make a README' })
    productTourTaskCreated(chatId, launch)
    const h = await mount(sole, ['owner'], [card(), reply('another-agent'), reply('exact-agent', unrelatedId)])
    try {
      expect(h.container.textContent).toBe('waiting')
      expect(readProductTourTask(chatId)?.run?.result).toBeUndefined()
      await h.draw([card(), reply()])
      expect(h.container.textContent).toBe('reply')
      expect(readProductTourTask(chatId)?.run?.result).toMatchObject({ replyId: 'reply', agentName: 'Agent renamed' })
    } finally { h.cleanup() }
  })

  it('uses only the gateway error in the actual first card’s delivered turn, with the existing credit action', async () => {
    cleanup = prepareProductTourTask({ chatId, prompt: 'Make a README' })
    productTourTaskCreated(chatId, launch)
    host.turns = [quotaTurn(unrelatedId)]
    const h = await mount(sole, ['owner'], [card()])
    try {
      expect(host.watch).toHaveBeenCalledWith('local', launch.sessionId, true, undefined, false, true)
      expect(h.container.textContent).toBe('waiting')
      host.turns = [quotaTurn(unrelatedId), quotaTurn(cardId)]
      await h.draw([card()])
      expect(h.container.textContent).toBe('积分已用完，充值后继续')
      expect(readProductTourTask(chatId)?.run?.result).toMatchObject({ cardId, failure: '积分已用完，充值后继续', recharge: true })
      await act(async () => { cleanup?.(); cleanup = undefined })
      expect(readProductTourTask(chatId)).toBeUndefined()
      expect(h.container.textContent).toBe('积分已用完，充值后继续')
    } finally { h.cleanup() }
  })

  it('only shows offline for a known offline device, not for the missing directory row', async () => {
    cleanup = prepareProductTourTask({ chatId, prompt: 'Make a README' })
    productTourTaskCreated(chatId, launch)
    const h = await mount(sole, ['owner'], [card('remote')])
    try {
      expect(h.container.textContent).toBe('waiting')
      host.devices = [{ device_id: 'remote', is_online: false }]
      await h.draw([card('remote')])
      expect(readProductTourTask(chatId)?.run?.result).toMatchObject({ offline: true })
      expect(host.watch).toHaveBeenLastCalledWith(null, null, false, undefined, false, false)
    } finally { h.cleanup() }
  })
})
