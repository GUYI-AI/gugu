// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { notify } from '@/lib/notices'
import { useTimelineFailureNotice } from '@/components/session-watch/useTimelineFailureNotice'

vi.mock('@/lib/notices', () => ({ notify: vi.fn(), dismissNotice: vi.fn() }))
const toast = vi.hoisted(() => vi.fn())
vi.mock('@/components/toastContext', () => ({ useToast: () => ({ toast }) }))
vi.mock('@/session/renderer/localization/locale-store', () => ({
  translateSessionMessage: (key: string, values?: Record<string, string>) => `${key}${values ? ` ${JSON.stringify(values)}` : ''}`,
}))

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => { await act(() => root.unmount()); container.remove(); vi.clearAllMocks(); vi.unstubAllGlobals() })

const idle = { error: null, busy: false, retry: null }
function Probe({ error, journal }: { error: string | null; journal: Parameters<typeof useTimelineFailureNotice>[3] }) {
  useTimelineFailureNotice('device/s', error, idle, journal)
  return null
}

// @@@unreachable-journal: a journal behind a disk not connected is said where it is, on which machine, with a retry;
// never the generic read failure, which a page retries in silence.
it('says a journal out of reach with its link and machine, and its retry reads again', async () => {
  const reload = vi.fn()
  await act(() => root.render(<Probe error="/data/session-journal" journal={{ link: '/data/session-journal', device: 'mac1', reload }} />))
  expect(toast).not.toHaveBeenCalled()
  expect(notify).toHaveBeenCalledOnce()
  const shown = vi.mocked(notify).mock.calls[0]![0] as { title: string; tier: string; action: { label: string; onClick: () => void } }
  expect(shown).toMatchObject({ tier: 'error', duration: Infinity, title: 'transcript.condition.journalUnreachableOn {"link":"/data/session-journal","device":"mac1"}',
    action: { label: 'transcript.condition.retry' } })
  shown.action.onClick()
  expect(reload).toHaveBeenCalledOnce()
})

it('on this machine it names no machine; any other read failure stays a toast', async () => {
  await act(() => root.render(<Probe error="/data/j" journal={{ link: '/data/j', device: null, reload: vi.fn() }} />))
  expect(vi.mocked(notify).mock.calls[0]![0]).toMatchObject({ title: 'transcript.condition.journalUnreachable {"link":"/data/j"}' })
  await act(() => root.render(<Probe error="record unreadable" journal={null} />))
  expect(toast).toHaveBeenCalledOnce()
})
