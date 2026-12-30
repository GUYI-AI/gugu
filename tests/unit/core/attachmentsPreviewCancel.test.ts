// A preview goes up beside its original: cancelling the upload stops both.
import { expect, it, vi } from 'vitest'
import { drawImagePreviews, withUploadedAttachment, type AttachmentsEndpoint, type AttachmentUploadTransport } from '../../../packages/core/src/cloud/attachmentsApi'

const scope = { chat_id: 'chat', as: 'fixture', request_id: 'permit-a' }
const plan = { url: 'https://storage.invalid/object', fields: {}, max_bytes: 32, method: 'PUT', staging_key: 'direct/fixture/permit-a' }

function fixture() {
  const routes: string[] = []
  const fetch = vi.fn<typeof globalThis.fetch>(async input => {
    const name = new URL(String(input)).pathname.split('/').at(-1) ?? ''
    routes.push(name)
    return Response.json(name === 'upload' ? plan : {})
  })
  const upload = vi.fn<AttachmentUploadTransport>().mockResolvedValue({ status: 200 })
  const endpoint: AttachmentsEndpoint = { supabaseUrl: 'https://signer.invalid', anonKey: 'fixture', token: 'fixture', fetch, upload }
  return { endpoint, routes }
}

it('draws no preview of an upload cancelled while its bytes are hashed', async () => {
  const draw = vi.fn(async () => new Blob(['frame'], { type: 'image/jpeg' })), warn = vi.fn()
  drawImagePreviews({ draw, warn, videos: true })
  const f = fixture(), cancel = new AbortController()
  const going = withUploadedAttachment(f.endpoint, { bytes: new Blob(['video']), name: 'clip.mp4', contentType: 'video/mp4' }, scope, async key => key, { signal: cancel.signal })
  cancel.abort()
  await expect(going).rejects.toThrow()
  expect(draw).not.toHaveBeenCalled()
  expect(f.routes).toEqual([])
})

it('sends no preview of an upload cancelled while it is drawn', async () => {
  let drawn = (_preview: Blob) => {}
  const draw = vi.fn(() => new Promise<Blob>(resolve => { drawn = resolve })), warn = vi.fn()
  drawImagePreviews({ draw, warn, videos: true })
  const f = fixture(), cancel = new AbortController()
  const going = withUploadedAttachment(f.endpoint, { bytes: new Blob(['video']), name: 'clip.mp4', contentType: 'video/mp4', sha256: 'a'.repeat(64) }, scope,
    async key => key, { signal: cancel.signal })
  going.catch(() => undefined)
  await vi.waitFor(() => expect(draw).toHaveBeenCalled())
  cancel.abort()
  await expect(going).rejects.toThrow()
  const asked = f.routes.length
  drawn(new Blob(['frame'], { type: 'image/jpeg' }))
  await new Promise(resolve => setTimeout(resolve, 50))
  expect(f.routes.slice(asked)).toEqual([])
  expect(warn).not.toHaveBeenCalled()
})
