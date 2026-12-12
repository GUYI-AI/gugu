import { JSDOM } from 'jsdom'
import { vi } from 'vitest'
import type { Settlement, SettlementResponse, SessionpageSessionRespondResult } from '@gugu/session-core/session-record/contract'

/** Drive the real phone approval through the timeline service without Electron IPC. */
export async function clickHostDenial(item: Settlement, runtime: 'acp' | 'pty', text: string, respond: (input: SettlementResponse) => Promise<SessionpageSessionRespondResult>, restoreNote = (_text: string) => {}) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost', pretendToBeVisual: true })
  const { window } = dom
  for (const key of ['window', 'document', 'HTMLElement', 'HTMLTextAreaElement', 'localStorage', 'location'] as const) vi.stubGlobal(key, window[key])
  const { createRoot } = await import('react-dom/client')
  const { act } = await import('react')
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const root = createRoot(window.document.getElementById('root')!)
  try {
    const { useSettlementApproval } = await import('@/components/chat/settlement-approval')
    const { ApprovalCard, MessageProvider } = await import('@gugu/session-ui/react/components')
    let pending: Promise<unknown> | undefined
    const Card = () => {
      const approval = useSettlementApproval({ settlements: { [item.itemId]: item }, sessionId: null, runtime, mobile: true, respond, restoreNote })!
      return <ApprovalCard mobile request={approval.request} onResolve={(id, note) => pending = approval.resolve(id, note)} />
    }
    await act(async () => root.render(<MessageProvider locale="en-US" translate={key => key}><Card /></MessageProvider>))
    const field = window.document.querySelector('textarea')!
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text)
    await act(async () => { field.dispatchEvent(new window.Event('input', { bubbles: true })) })
    await act(async () => {
      window.document.querySelector<HTMLButtonElement>('[data-approval="deny-and-send"]')!.click()
      if (!pending) throw new Error('No answer from the approval card')
      await pending
    })
  } finally {
    await act(async () => root.unmount())
    vi.unstubAllGlobals()
    window.close()
  }
}
