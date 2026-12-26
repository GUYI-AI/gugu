// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { chatFolderPreview } from '@/components/preview/chat-folder-preview-registration'
import { htmlRenderPageServer } from '@/components/preview/html-render-page'

const answer = vi.hoisted(() => vi.fn(async (_response: unknown) => {}))
const phone = vi.hoisted(() => ({ plugins: ['GuguPreviewOrigins'] }))
vi.mock('@capacitor/core', () => ({ registerPlugin: () => ({ answer }), Capacitor: { isPluginAvailable: (name: string) => phone.plugins.includes(name) } }))
vi.mock('@/platform', () => ({ platform: { kind: 'capacitor' } }))
vi.mock('@/session/renderer/lib/ipc', () => ({ events: {}, rpc: {} }))
vi.mock('@/components/appSlot/phoneAppHost', () => ({
  chatDocumentPlace: async () => ({ chatId: 'chat', path: 'index.html' }),
  besideChatDocument: async () => ({ kind: 'offline', machine: 'Studio', deviceId: 'peer', itemId: 'photo-id' }),
}))

it('gives the phone holder watch the image ID, not the HTML ID or a WebView response field', async () => {
  const offline = vi.fn()
  const register = chatFolderPreview('document-id', {
    unavailable: 'Unavailable', outside: 'Outside', offline: 'Offline: {machine}',
    palette: { surface: 'white', border: 'gray', text: 'black' },
  }, offline)
  const registration = await register!('<img src="front.png">')
  if (!registration.ok) throw new Error(registration.message)
  try {
    const previewId = new URL(registration.url).hostname.split('.')[0]
    window.dispatchEvent(Object.assign(new Event('guguPreviewRequest'), { previewId, requestId: 'request', resource: '/front.png', range: null }))
    await vi.waitFor(() => expect(answer).toHaveBeenCalledOnce())
    expect(offline).toHaveBeenCalledWith({ deviceId: 'peer', machine: 'Studio', itemId: 'photo-id' })
    expect(JSON.stringify(answer.mock.calls)).not.toContain('photo-id')
  } finally { registration.release() }
})

it('an iPhone, whose WebView answers no preview address, draws a reply\'s page in place and gives a document alone', () => {
  const copy = { unavailable: '', outside: '', offline: '', palette: { surface: '', border: '', text: '' } }
  expect(htmlRenderPageServer()).toBeTypeOf('function')
  phone.plugins = []
  try {
    expect(htmlRenderPageServer()).toBeUndefined()
    expect(chatFolderPreview('document-id', copy, vi.fn())).toBeUndefined()
  } finally { phone.plugins = ['GuguPreviewOrigins'] }
})
