import { createRequire } from 'node:module'
import { sep } from 'node:path'
import { JSDOM } from 'jsdom'
import { vi } from 'vitest'
import type { Settlement, SettlementResponse, SessionpageSessionRespondResult } from '@gugu/session-core/session-record/contract'

/** Drive the real phone approval through the timeline service without Electron IPC. */
export async function clickHostDenial(item: Settlement, runtime: 'acp' | 'pty', text: string, respond: (input: SettlementResponse) => Promise<SessionpageSessionRespondResult>, restoreNote = (_text: string) => {}) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost', pretendToBeVisual: true })
  const { window } = dom
  for (const key of ['window', 'document', 'HTMLElement', 'HTMLTextAreaElement', 'localStorage', 'location'] as const) vi.stubGlobal(key, window[key])
  const { createRoot, restore } = reactDomUnder()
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
    restore()
  }
}

/**
 * @@@dom-at-load - react-dom decides once, as it loads, whether there is a DOM whose input events it can hear. The unit
 * projects share a worker across files (`isolate: false`) and load node_modules once per worker: when a file without a
 * window loaded react-dom first, this card's textarea never heard its input and Deny and send never showed. So a copy is
 * loaded under this window, and the worker's own copy is put back after it.
 */
function reactDomUnder(): typeof import('react-dom/client') & { restore(): void } {
  const require = createRequire(import.meta.url)
  const own = (key: string) => key.includes(`${sep}react-dom${sep}`)
  const kept = Object.fromEntries(Object.entries(require.cache).filter(([key]) => own(key)))
  for (const key of Object.keys(kept)) delete require.cache[key]
  const client = require('react-dom/client') as typeof import('react-dom/client')
  return { ...client, restore: () => {
    for (const key of Object.keys(require.cache)) if (own(key)) delete require.cache[key]
    Object.assign(require.cache, kept)
  } }
}
