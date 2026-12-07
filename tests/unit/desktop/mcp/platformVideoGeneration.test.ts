import { afterEach, describe, expect, test, vi } from 'vitest'
import { platformVideoGenerationForSession } from '../../../../apps/desktop/electron/sessionpage/sessionpage-platform-video'

const ports = vi.hoisted(() => ({
  invoke: vi.fn(),
  delay: vi.fn(),
  capability: vi.fn(),
  session: vi.fn(),
}))
vi.mock('node:timers/promises', () => ({ setTimeout: ports.delay }))
vi.mock('../../../../apps/desktop/electron/model-access', () => ({ invokeMediaModelAccess: ports.invoke }))
vi.mock('../../../../apps/desktop/electron/sessionpage/sessionpage-platform-model', () => ({
  heldPlatformModelForSession: ports.capability,
  platformCredentialGenerationForSession: ports.session,
}))

const auth = async () => ({ userId: 'owner', accessToken: 'test-token' })
const input = { chatId: 'room', callId: 'tool-call', prompt: 'A paper boat', durationSeconds: 5 }
const artifact = {
  type: 'artifact.ready', kind: 'video', index: 0,
  fileRef: { item_id: '0d000000-0000-4000-8000-000000000004', version: 1 },
  filename: 'video.mp4', mimeType: 'video/mp4',
}

function grantVideo() {
  ports.session.mockReturnValue('ticket-1')
  ports.capability.mockReturnValue({ modelCapability: { platformCallableRoutes: { '/v1/videos': ['video-fixture'] } } })
}

afterEach(() => {
  vi.resetAllMocks()
})

describe('platform video generation', () => {
  test('uses one submission, polls with the current session ticket and returns the published artifact', async () => {
    grantVideo()
    ports.session.mockReturnValueOnce('ticket-1').mockReturnValueOnce('ticket-1').mockReturnValue('ticket-2')
    ports.invoke
      .mockResolvedValueOnce({ jobId: 'video-job', status: 'queued' })
      .mockResolvedValueOnce({ jobId: 'video-job', status: 'publishing' })
      .mockResolvedValueOnce({ jobId: 'video-job', status: 'completed', artifact })
    const { signal } = new AbortController()
    const promise = platformVideoGenerationForSession('conversation').run(input, auth, signal)
    await expect(promise).resolves.toEqual(artifact)
    expect(ports.invoke.mock.calls.map(([, , requestSignal]) => requestSignal)).toEqual([signal, signal, signal])
    expect(ports.delay).toHaveBeenLastCalledWith(2500, undefined, { signal })
    expect(ports.invoke.mock.calls.map(([, body]) => body)).toEqual([
      { action: 'generate_video', session_id: 'ticket-1', chat_id: 'room', call_id: expect.stringMatching(/^[a-f0-9]{64}$/), prompt: input.prompt, durationSeconds: 5 },
      { action: 'video_status', session_id: 'ticket-2', job_id: 'video-job' },
      { action: 'video_status', session_id: 'ticket-2', job_id: 'video-job' },
    ])
  })

  test('sends the chosen model and options, and returns the model and estimate the job was admitted at', async () => {
    grantVideo()
    ports.invoke
      .mockResolvedValueOnce({ jobId: 'video-job', status: 'queued', model: 'video-cheap', price_cny: 0.5832 })
      .mockResolvedValueOnce({ jobId: 'video-job', status: 'completed', model: 'video-cheap', artifact })
    await expect(platformVideoGenerationForSession('conversation')
      .run({ ...input, model: 'video-cheap', options: { ratio: '9:16' } }, auth, new AbortController().signal))
      .resolves.toEqual({ ...artifact, model: 'video-cheap', price_cny: 0.5832 })
    expect(ports.invoke.mock.calls[0][1]).toMatchObject({ action: 'generate_video', model: 'video-cheap', options: { ratio: '9:16' } })
  })

  test('leaves model and options out when the agent did not choose, so the service picks the default', async () => {
    grantVideo()
    ports.invoke.mockResolvedValueOnce({ jobId: 'video-job', status: 'completed', artifact })
    await platformVideoGenerationForSession('conversation').run(input, auth, new AbortController().signal)
    expect(Object.keys(ports.invoke.mock.calls[0][1])).not.toContain('model')
    expect(Object.keys(ports.invoke.mock.calls[0][1])).not.toContain('options')
  })

  test('says a refused model choice cost nothing and points to media_models', async () => {
    grantVideo()
    ports.invoke.mockRejectedValueOnce(Object.assign(new Error('video-dear is estimated at ¥2.7 per call, above the per-call cap of ¥1'), { reason: 'price_cap_exceeded' }))
    await expect(platformVideoGenerationForSession('conversation').run({ ...input, model: 'video-dear' }, auth, new AbortController().signal))
      .rejects.toThrow(/above the per-call cap of ¥1\. This was not charged\. Call media_models/)
  })

  test('lists media models through the service for this person', async () => {
    grantVideo()
    ports.invoke.mockResolvedValueOnce({ modality: 'video', models: [], default: null })
    await expect(platformVideoGenerationForSession('conversation').models(auth, new AbortController().signal))
      .resolves.toEqual({ modality: 'video', models: [], default: null })
    expect(ports.invoke.mock.calls[0][1]).toEqual({ action: 'media_models', modality: 'video' })
  })

  test('stops polling on the session signal without starting a new job', async () => {
    grantVideo()
    const controller = new AbortController()
    const stopped = new Error('session stopped')
    ports.invoke.mockResolvedValueOnce({ jobId: 'video-job', status: 'running' })
    ports.delay.mockImplementationOnce(async (_ms, _value, { signal }) => {
      controller.abort(stopped)
      signal.throwIfAborted()
    })
    await expect(platformVideoGenerationForSession('conversation').run(input, auth, controller.signal))
      .rejects.toBe(stopped)
    expect(ports.invoke).toHaveBeenCalledOnce()
  })

  test('surfaces the cloud timeout for the existing job', async () => {
    grantVideo()
    ports.invoke
      .mockResolvedValueOnce({ jobId: 'video-job', status: 'running' })
      .mockResolvedValueOnce({ jobId: 'video-job', status: 'failed', error: { code: 'generation_timeout' } })
    await expect(platformVideoGenerationForSession('conversation').run(input, auth, new AbortController().signal))
      .rejects.toThrow('The video took longer than 10 minutes and was abandoned; if the provider finishes it later, it will not be posted to the chat. This may still be charged. Try again later, or with a shorter duration. (video job video-job)')
    expect(ports.invoke.mock.calls.map(([, body]) => body.action)).toEqual(['generate_video', 'video_status'])
  })

  test('leaves an ambiguous submission alone', async () => {
    grantVideo()
    ports.invoke.mockResolvedValue({ jobId: 'video-job', status: 'submission_unknown' })
    await expect(platformVideoGenerationForSession('conversation').run(input, auth, new AbortController().signal))
      .rejects.toThrow('It is not certain whether the video request reached the provider')
    expect(ports.invoke).toHaveBeenCalledOnce()
  })

  test('says the gateway\'s own words for a refused submission (gugu-dev#2368)', async () => {
    grantVideo()
    ports.invoke.mockResolvedValue({
      jobId: 'video-job', status: 'failed', error: { code: 'submission_rejected', message: 'The prompt was refused.' },
    })
    await expect(platformVideoGenerationForSession('conversation').run(input, auth, new AbortController().signal))
      .rejects.toThrow(/^The prompt was refused\. \(video job video-job\)$/)
  })

  test('requires a video route on the active ticket', async () => {
    ports.session.mockReturnValue('ticket-1')
    const video = platformVideoGenerationForSession('conversation')
    expect(video.available()).toBe(false)
    await expect(video.run(input, auth, new AbortController().signal)).rejects.toThrow('does not grant')
    expect(ports.invoke).not.toHaveBeenCalled()
  })
})
