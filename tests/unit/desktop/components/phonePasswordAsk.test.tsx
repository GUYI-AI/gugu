// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Settlement, SettlementResponse } from '@gugu/session-core/session-record/contract'
import type { PasswordSaveRequest } from '../../../../packages/core/src/shared/passwordBetaProtocol'

// An Agent's password_save, as the host asks it in its session (beta-messages.ts), followed on a phone.
const view: PasswordSaveRequest = { kind: 'save', requestId: '55555555-5555-4555-8555-555555555555', origin: 'https://github.com', agent: 'agent-1', agentName: 'Research helper',
  sessionTitle: 'Sign up', sessionId: 'session-1', deviceId: 'device-1', expiresAt: Date.now() + 60_000 }
const item: Settlement = { itemId: view.requestId, state: 'pending', kind: 'permission', title: 'Research helper asks you to save a credential for github.com',
  options: [{ optionId: 'reject', name: 'Refuse', kind: 'reject_once' }], origin: { source: 'password', payload: view }, optionId: null, resolvedBy: null, resolvedAt: null }

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
afterEach(() => { document.body.innerHTML = '' })

async function phoneCard(respond: (input: SettlementResponse) => Promise<never>) {
  const { useSettlementApproval } = await import('@/components/chat/settlement-approval')
  const { ApprovalCard, MessageProvider } = await import('@gugu/session-ui/react/components')
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const Card = () => {
    const approval = useSettlementApproval({ settlements: { [item.itemId]: item }, sessionId: null, runtime: 'acp', mobile: true, respond, restoreNote: () => {} })!
    // As the phone composer passes it (SessionConversation.tsx): stop only where the approval keeps it.
    return <ApprovalCard mobile request={approval.request} onResolve={(id, note) => approval.resolve(id, note)} onStop={approval.stoppable ? () => {} : undefined} />
  }
  await act(async () => root.render(<MessageProvider locale="en-US" translate={key => key}><Card /></MessageProvider>))
  return { host, unmount: () => act(() => root.unmount()) }
}

describe('a password request on the phone, until it draws the password card', () => {
  it('is worded in the app language, says to handle it on a computer, and offers only 「拒绝」 for this request', async () => {
    const { setLocalePreference, getLocaleSnapshot } = await import('../../../../apps/desktop/src/i18n')
    const prior = getLocaleSnapshot().preference
    const answers: SettlementResponse[] = []
    const respond = async (input: SettlementResponse) => { answers.push(input); return { accepted: true } as never }
    try {
      for (const [locale, title, onComputer, refuse] of [
        ['en-US', 'Research helper asks you to save a password for github.com', 'Handle this on a computer.', 'Refuse'],
        ['zh-CN', 'Research helper 请你保存 github.com 的密码', '请在电脑上处理', '拒绝'],
      ] as const) {
        act(() => setLocalePreference(locale))
        const { host, unmount } = await phoneCard(respond)
        expect(host.textContent).toContain(title)
        expect(host.textContent).toContain(onComputer)
        const buttons = [...host.querySelectorAll<HTMLButtonElement>('[data-approval="option"]')]
        expect(buttons.map(button => button.textContent)).toEqual([refuse])
        expect([...host.querySelectorAll('button')].map(button => button.textContent)).toEqual([refuse])
        await act(async () => buttons[0]!.click())
        await unmount()
      }
    } finally {
      act(() => setLocalePreference(prior))
    }
    expect(answers).toEqual([{ itemId: view.requestId, kind: 'permission', optionId: 'reject' }, { itemId: view.requestId, kind: 'permission', optionId: 'reject' }])
  })
})
