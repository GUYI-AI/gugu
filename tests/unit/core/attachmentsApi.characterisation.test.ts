import { describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  AttachmentsError,
  contentRequestId,
  drawImagePreviews,
  finishDeclaredAttachment,
  offerImagePreviewOf,
  uploadAttachmentPlan,
  withUploadedAttachment,
  type AttachmentUploadPlan,
  type AttachmentsEndpoint,
  type AttachmentUploadTransport,
} from '../../../packages/core/src/cloud/attachmentsApi'

const bytes = new Uint8Array([1, 2, 3, 4, 5])
const file = { bytes, name: 'payload.bin', contentType: 'application/octet-stream', sha256: 'a'.repeat(64) }
const scope = { chat_id: 'chat', as: 'fixture', request_id: 'permit-a' }
const message = { id: 'message-1', chat_id: scope.chat_id, as: scope.as }
const stagingKey = 'direct/fixture/permit-a'
const basicPlan: AttachmentUploadPlan = {
  url: 'https://storage.invalid/object',
  fields: {},
  max_bytes: 32,
  method: 'PUT',
  staging_key: stagingKey,
}
const declared = { staging_key: stagingKey, size_bytes: bytes.length, sha256: file.sha256 }
const failure = (status: number, error: string) => Response.json({ error, message: error }, { status })

function endpointFixture(route: (name: string, body: Record<string, unknown>) => Response | Promise<Response> = (name) => {
  throw new Error(`Unexpected operation: ${name}`)
}) {
  const operations: Array<{ name: string; body: Record<string, unknown> }> = []
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const name = new URL(String(input)).pathname.split('/').at(-1) ?? ''
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>
    operations.push({ name, body })
    return route(name, body)
  })
  const upload = vi.fn<AttachmentUploadTransport>().mockResolvedValue({ status: 200 })
  const endpoint: AttachmentsEndpoint = {
    supabaseUrl: 'https://signer.invalid',
    anonKey: 'fixture',
    token: 'fixture',
    fetch,
    upload,
  }
  return { endpoint, operations, upload }
}

function signedParts(count: number, signature = 'first') {
  return Array.from({ length: count }, (_, index) => ({
    n: index + 1,
    bytes: 1,
    url: `https://storage.invalid/part/${index + 1}/${signature}`,
    headers: { 'Content-Length': '1', 'content-type': file.contentType },
  }))
}

describe('attachment transfer plans', () => {
  it('sends an ordinary form with its signed fields and exact file contents', async () => {
    const f = endpointFixture()
    const plan: AttachmentUploadPlan = { ...basicPlan, method: 'POST', fields: { key: 'object', policy: 'fixture' } }

    await uploadAttachmentPlan(f.endpoint, plan, file)
    const [url, request] = f.upload.mock.calls[0]!
    expect(url).toBe(plan.url)
    expect(request.method).toBe('POST')
    expect(request.body).toBeInstanceOf(FormData)
    if (!(request.body instanceof FormData)) throw new Error('expected a signed form')
    expect(request.body.get('key')).toBe('object')
    expect(request.body.get('policy')).toBe('fixture')
    const sent = request.body.get('file')
    if (!(sent instanceof Blob)) throw new Error('expected a file part')
    expect(await sent.arrayBuffer()).toEqual(bytes.buffer)
  })

  it.each([
    { staging_key: stagingKey, status: 400, allowExisting: true, accepted: true },
    { staging_key: stagingKey, status: 400, allowExisting: false, accepted: false },
    { staging_key: 'staging/fixture/permit-a', status: 400, allowExisting: true, accepted: false },
    { staging_key: 'staging/fixture/permit-a', status: 409, allowExisting: true, accepted: true },
  ])('preserves the storage duplicate rule for $staging_key status $status allowExisting=$allowExisting', async (
    { staging_key, status, allowExisting, accepted },
  ) => {
    const f = endpointFixture()
    f.upload.mockResolvedValueOnce({ status, said: 'object exists' })
    const transfer = uploadAttachmentPlan(f.endpoint, { ...basicPlan, staging_key }, file, allowExisting)
    if (accepted) await expect(transfer).resolves.toBeUndefined()
    else await expect(transfer).rejects.toMatchObject({ status, code: 'failed', reason: `storing payload.bin failed: HTTP ${status} (object exists)` })
    expect(f.upload).toHaveBeenCalledOnce()
  })

  it('keeps three parts in flight and joins after reporting the final batch', async () => {
    const parts = signedParts(bytes.length)
    const stored = new Set<number>()
    const entered = parts.map(() => Promise.withResolvers<void>())
    const complete = parts.map(() => Promise.withResolvers<{ status: number }>())
    const f = endpointFixture((name, body) => {
      if (name === 'upload-parts') {
        for (const n of body.done as number[]) stored.add(n)
        return Response.json({ done: [...stored], todo: parts.filter((part) => !stored.has(part.n)) })
      }
      expect(name).toBe('upload-complete')
      expect([...stored].sort()).toEqual([1, 2, 3, 4, 5])
      return Response.json({})
    })
    const progress = vi.fn()
    f.upload.mockImplementation(async (url, init, onProgress) => {
      const part = parts.find((candidate) => candidate.url === url)
      if (!part || !(init.body instanceof Blob)) throw new Error('unexpected upload body')
      expect(new Headers(init.headers).has('content-length')).toBe(false)
      expect([...new Uint8Array(await init.body.arrayBuffer())]).toEqual([part.n])
      onProgress?.({ loaded: 1, total: 1 })
      entered[part.n - 1]!.resolve()
      return complete[part.n - 1]!.promise
    })
    const pending = uploadAttachmentPlan(f.endpoint, {
      ...basicPlan,
      parts: { part_bytes: 1, count: parts.length },
    }, file, false, progress)

    try {
      await Promise.all(entered.slice(0, 3).map((part) => part.promise))
      expect(f.upload).toHaveBeenCalledTimes(3)
      complete[1]!.resolve({ status: 200 })
      await entered[3]!.promise
      expect(f.upload).toHaveBeenCalledTimes(4)
    } finally {
      for (const part of complete) part.resolve({ status: 200 })
      await pending
    }
    expect(f.upload).toHaveBeenCalledTimes(5)
    expect(f.operations.map((operation) => operation.name)).toEqual(['upload-parts', 'upload-parts', 'upload-complete'])
    expect(progress).toHaveBeenLastCalledWith({ loaded: 5, total: 5 })
  })

  it.each([true, false])('signs a part again after one forbidden response (new signature succeeds=%s)', async (succeeds) => {
    const stored = new Set<number>()
    const f = endpointFixture((name, body) => {
      if (name === 'upload-complete') return Response.json({})
      for (const n of body.done as number[]) stored.add(n)
      return Response.json({
        done: [...stored],
        todo: stored.size ? [] : signedParts(1, f.upload.mock.calls.length === 0 ? 'first' : 'second'),
      })
    })
    f.upload.mockResolvedValueOnce({ status: 403 }).mockResolvedValueOnce({ status: succeeds ? 200 : 403 })
    const result = uploadAttachmentPlan(f.endpoint, { ...basicPlan, parts: { part_bytes: 5, count: 1 } }, file)

    if (succeeds) await expect(result).resolves.toBeUndefined()
    else await expect(result).rejects.toMatchObject({ status: 403, reason: 'Storage refused a fresh part signature for part 1' })
    expect(f.upload.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(['/part/1/first', '/part/1/second'])
    expect(f.operations.some(({ name }) => name === 'upload-complete')).toBe(succeeds)
  })

  it('joins again after an incomplete reply without resending parts already recorded', async () => {
    const parts = signedParts(1)
    let recorded = false
    let joins = 0
    const f = endpointFixture((name, body) => {
      if (name === 'upload-complete') return ++joins === 1 ? failure(409, 'upload_incomplete') : Response.json({})
      if ((body.done as number[]).includes(1)) recorded = true
      return Response.json({ done: recorded ? [1] : [], todo: recorded ? [] : parts })
    })

    await uploadAttachmentPlan(f.endpoint, { ...basicPlan, parts: { part_bytes: 1, count: 1 } }, file)
    expect(f.upload).toHaveBeenCalledOnce()
    expect(joins).toBe(2)
    expect(f.operations.map(({ name }) => name)).toEqual(['upload-parts', 'upload-parts', 'upload-complete', 'upload-parts', 'upload-complete'])
  })
})

describe('declared attachment permits', () => {
  it('checks the original permit before uploading after a restart', async () => {
    const f = endpointFixture(() => Response.json({}))

    await expect(finishDeclaredAttachment(f.endpoint, declared, file, message)).resolves.toBe(true)
    expect(f.operations).toEqual([{
      name: 'finish',
      body: { staging_key: stagingKey, file_name: file.name, content_type: file.contentType, message_id: message.id },
    }])
    expect(f.upload).not.toHaveBeenCalled()
  })

  it.each([
    { outcome: 'registered', operations: ['upload', 'file-preview', 'finish'] },
    { outcome: 'failed', operations: ['finish'] },
    { outcome: 'given up on', operations: ['finish'] },
  ])('makes the file readable only after its preview has been $outcome', async ({ outcome, operations }) => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const f = endpointFixture((name) => Response.json(name === 'upload' ? basicPlan : {}))
    let settle!: () => void
    const warn = vi.fn()
    drawImagePreviews({ warn, draw: () => new Promise((resolve, reject) => {
      settle = () => outcome === 'registered' ? resolve(new Blob(['small'], { type: 'image/webp' })) : reject(new Error('no decoder'))
    }) })
    offerImagePreviewOf(f.endpoint, bytes, 'image/png', file.sha256, scope.as)

    const finished = finishDeclaredAttachment(f.endpoint, declared, file, message)
    await vi.advanceTimersByTimeAsync(4_999)
    expect(f.operations).toEqual([])

    if (outcome === 'given up on') await vi.advanceTimersByTimeAsync(1)
    else settle()
    await expect(finished).resolves.toBe(true)
    expect(f.operations.map(({ name }) => name)).toEqual(operations)
    expect(warn).toHaveBeenCalledTimes(outcome === 'failed' ? 1 : 0)
  })

  it('places a folder file only after its preview has been registered', async () => {
    const f = endpointFixture((name) => Response.json(name === 'upload' ? basicPlan : {}))
    let draw!: (preview: Blob) => void
    drawImagePreviews({ warn: vi.fn(), draw: () => new Promise(resolve => { draw = resolve }) })
    const place = vi.fn(async () => { expect(f.operations.map(({ name }) => name)).toContain('file-preview') })

    const placed = withUploadedAttachment(f.endpoint, { ...file, name: 'picture.png', contentType: 'image/png' }, scope, place)
    await vi.waitFor(() => expect(f.upload).toHaveBeenCalledOnce())
    expect(place).not.toHaveBeenCalled()

    draw(new Blob(['small'], { type: 'image/webp' }))
    await placed
    expect(place).toHaveBeenCalledOnce()
  })

  it('honors a stop before any signing, writing, or finishing', async () => {
    const f = endpointFixture()

    await expect(finishDeclaredAttachment(f.endpoint, declared, file, message, { stopped: () => true })).resolves.toBe(false)
    expect(f.operations).toEqual([])
    expect(f.upload).not.toHaveBeenCalled()
  })

  it('resumes a missing stored object under the same permit and finishes the original declaration', async () => {
    let finishes = 0
    const f = endpointFixture((name, body) => {
      if (name === 'finish') return ++finishes === 1 ? failure(409, 'upload_missing') : Response.json({})
      expect(body.request_id).toBe(scope.request_id)
      return Response.json(basicPlan)
    })

    const existing = { ...basicPlan, status: 'stored' as const }
    await expect(finishDeclaredAttachment(f.endpoint, { ...declared, plan: existing }, file, message)).resolves.toBe(true)
    expect(f.operations.map(({ name }) => name)).toEqual(['finish', 'upload', 'finish'])
    expect(f.operations[2]!.body).not.toHaveProperty('upload_key')
    expect(f.upload).toHaveBeenCalledOnce()
  })

  it('reports a new permit against the original declaration after changed bytes', async () => {
    const next = await contentRequestId('attachment-upload-permit', scope.request_id)
    const newKey = `direct/fixture/${next}`
    const f = endpointFixture((name, body) => {
      if (name === 'upload') {
        expect(body.request_id).toBe(next)
        return Response.json({ ...basicPlan, staging_key: newKey })
      }
      return body.upload_key === newKey ? Response.json({}) : failure(409, 'upload_changed')
    })

    await expect(finishDeclaredAttachment(f.endpoint, { ...declared, plan: basicPlan }, file, message)).resolves.toBe(true)
    expect(f.operations.map(({ name }) => name)).toEqual(['finish', 'upload', 'finish'])
    expect(f.operations[2]!.body).toMatchObject({ staging_key: stagingKey, upload_key: newKey, message_id: message.id })
    expect(f.upload).toHaveBeenCalledTimes(2)
  })

  it.each([
    { code: 'expired', status: 410, rollsOver: true },
    { code: 'upload_incomplete', status: 409, rollsOver: false },
  ])('recovers a multipart control failure $code with the right permit', async ({ code, status, rollsOver }) => {
    const nextId = rollsOver ? await contentRequestId('attachment-upload-permit', scope.request_id) : scope.request_id
    const nextKey = `direct/fixture/${nextId}`
    const f = endpointFixture((name, body) => {
      if (name === 'upload-parts') return failure(status, code)
      if (name === 'upload') {
        expect(body.request_id).toBe(nextId)
        return Response.json({ ...basicPlan, staging_key: nextKey })
      }
      return Response.json({})
    })

    const plan = { ...basicPlan, parts: { part_bytes: 5, count: 1 } }
    await expect(finishDeclaredAttachment(f.endpoint, { ...declared, plan }, file, message)).resolves.toBe(true)
    expect(f.operations.map(({ name }) => name)).toEqual(['upload-parts', 'upload', 'finish'])
    expect(f.operations[2]!.body).toMatchObject({ staging_key: stagingKey, message_id: message.id })
    if (rollsOver) expect(f.operations[2]!.body).toHaveProperty('upload_key', nextKey)
    else expect(f.operations[2]!.body).not.toHaveProperty('upload_key')
    expect(f.upload).toHaveBeenCalledOnce()
  })

  it('revalidates an expired local deadline with the same request id before writing', async () => {
    const expires_at = new Date(0).toISOString()
    const f = endpointFixture((name, body) => {
      if (name === 'finish') return Response.json({})
      expect(body.request_id).toBe(scope.request_id)
      return Response.json(basicPlan)
    })

    await expect(finishDeclaredAttachment(f.endpoint, { ...declared, plan: { ...basicPlan, expires_at } }, file, message)).resolves.toBe(true)
    expect(f.operations.map(({ name }) => name)).toEqual(['upload', 'finish'])
    expect(f.upload).toHaveBeenCalledOnce()
  })
})

it('retries an ordinary missing object once and retains the original storage error on a repeated refusal', async () => {
  let plans = 0
  const f = endpointFixture(() => Response.json(++plans === 1 ? { ...basicPlan, status: 'stored' } : basicPlan))
  const refusal = new AttachmentsError('place', 409, 'upload_missing', 'missing from store')
  const use = vi.fn(async (_permit: string) => { throw refusal })

  await expect(withUploadedAttachment(f.endpoint, file, scope, use)).rejects.toBe(refusal)
  expect(use.mock.calls).toEqual([[stagingKey], [stagingKey]])
  expect(f.operations.map(({ body }) => body.request_id)).toEqual([scope.request_id, scope.request_id])
  expect(f.upload).toHaveBeenCalledOnce()
})

it('uses the successor permit when ordinary registration finds different bytes', async () => {
  const nextId = await contentRequestId('attachment-upload-permit', scope.request_id)
  const nextKey = `direct/fixture/${nextId}`
  const f = endpointFixture((_name, body) => Response.json({
    ...basicPlan,
    staging_key: `direct/fixture/${body.request_id}`,
  }))
  const use = vi.fn(async (key: string) => {
    if (key === stagingKey) throw new AttachmentsError('commit', 409, 'upload_changed', 'different bytes')
    return key
  })

  await expect(withUploadedAttachment(f.endpoint, file, scope, use)).resolves.toBe(nextKey)
  expect(use.mock.calls).toEqual([[stagingKey], [nextKey]])
  expect(f.operations.map(({ body }) => body.request_id)).toEqual([scope.request_id, nextId])
  expect(f.upload).toHaveBeenCalledTimes(2)
})

it.each(['not_configured', 'unavailable'])('recovers a temporary %s bucket failure while requesting an upload', async (code) => {
  let asks = 0
  const f = endpointFixture(() => ++asks === 1
    ? Response.json({ error: code, message: 'Supabase attachment storage request failed' }, { status: 503 })
    : Response.json(basicPlan))
  await expect(withUploadedAttachment(f.endpoint, file, scope, async key => key)).resolves.toBe(stagingKey)
  expect(asks).toBe(2)
  expect(f.upload).toHaveBeenCalledTimes(1)
})

it('a transfer settings hint on the upload response stops retries even if the message changes', async () => {
  const f = endpointFixture(() => Response.json({
    error: 'not_configured', details: 'file_transfer_not_configured', message: 'Missing transfer parameter',
  }, { status: 503 }))
  await expect(withUploadedAttachment(f.endpoint, file, scope, async key => key))
    .rejects.toMatchObject({ code: 'file_transfer_not_configured' })
  expect(f.operations).toHaveLength(1)
  expect(f.upload).not.toHaveBeenCalled()
})
