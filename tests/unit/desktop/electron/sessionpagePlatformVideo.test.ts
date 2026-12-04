import { expect, test, vi } from 'vitest'
import { videoGenerationArgs } from '../../../../apps/desktop/electron/mcp/gugu-video-generation'
import { invokeVideoModelAccess } from '../../../../apps/desktop/electron/model-access'
import { platformVideoGenerationForSession } from '../../../../apps/desktop/electron/sessionpage/sessionpage-platform-video'

vi.mock('../../../../apps/desktop/electron/model-access', () => ({ invokeVideoModelAccess: vi.fn() }))
vi.mock('../../../../apps/desktop/electron/sessionpage/sessionpage-platform-model', () => ({
  heldPlatformModelForSession: () => ({ modelCapability: { platformCallableRoutes: {
    '/v1/videos': ['doubao-seedance-2-0', 'wan3.0-video'],
  } } }),
  platformCredentialGenerationForSession: () => 'access-session',
}))

test.each(['doubao-seedance-2-0', 'wan3.0-video', undefined] as const)(
  'forwards the optional video model %s to model-access', async (model) => {
    const body = videoGenerationArgs.parse({ chat_id: 'chat', prompt: 'A quiet garden', model })
    const artifact = {
      type: 'artifact.ready', kind: 'video', index: 0,
      fileRef: { item_id: '00000000-0000-4000-8000-000000000001' }, filename: 'garden.mp4', mimeType: 'video/mp4',
    }
    const invoke = vi.mocked(invokeVideoModelAccess)
    invoke.mockResolvedValueOnce({ jobId: 'job', status: 'completed', artifact })
    const auth = { accessToken: 'test-token', userId: 'test-user' }
    const authenticate = async () => auth
    const signal = new AbortController().signal
    const video = platformVideoGenerationForSession('client-session')

    await expect(video.run({ chatId: body.chat_id, callId: 'call', prompt: body.prompt, model: body.model }, authenticate, signal))
      .resolves.toEqual(artifact)
    expect(invoke).toHaveBeenLastCalledWith(auth, expect.objectContaining({
      action: 'generate_video', session_id: 'access-session', model,
    }), signal)
  },
)

test('rejects aliases outside the two video models', () => {
  expect(videoGenerationArgs.safeParse({ chat_id: 'chat', prompt: 'A quiet garden', model: 'gugu-video-stub' }).success).toBe(false)
})
