import { act } from 'react'
import { afterEach, expect, it } from 'vitest'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { ToastProvider } from '@/components/Toast'
import { useToast } from '@/components/toastContext'
import { toast as sonner } from 'sonner'

// Every toast watches whether the document is hidden. sonner 2.0.7 added that listener on document and removed it from
// window, so each toast that closed left its listener and closure on document for the life of the app.
const live = new Map<EventListenerOrEventListenerObject, number>()
const add = Document.prototype.addEventListener
const remove = Document.prototype.removeEventListener
function count() {
  Document.prototype.addEventListener = function (type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) {
    if (type === 'visibilitychange' && this === document) live.set(listener, (live.get(listener) ?? 0) + 1)
    return add.call(this, type, listener, options)
  }
  Document.prototype.removeEventListener = function (type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) {
    if (type === 'visibilitychange' && this === document && live.has(listener)) live.delete(listener)
    return remove.call(this, type, listener, options)
  }
}

let harness: ReturnType<typeof createReactHarness>
afterEach(() => {
  harness?.cleanup()
  sonner.dismiss()
  Document.prototype.addEventListener = add
  Document.prototype.removeEventListener = remove
  live.clear()
})

function Show() {
  const { toast } = useToast()
  return <button onClick={() => { for (let i = 0; i < 5; i++) toast(`toast ${i}`, 'info') }}>show</button>
}

it('toasts that close leave no visibility listener on the document', async () => {
  harness = createReactHarness()
  await renderWithAppProviders(harness, <ToastProvider><Show /></ToastProvider>)
  count()
  await act(async () => { harness.container.querySelector('button')!.click() })
  await until('the toasts appear', () => document.querySelectorAll('[data-sonner-toast]').length === 5)
  expect(live.size).toBeGreaterThan(0)
  await act(async () => { sonner.dismiss() })
  await until('the toasts are gone', () => document.querySelectorAll('[data-sonner-toast]').length === 0)
  expect(live.size).toBe(0)
})
