import { anySignal } from '@gugu/core/shared/anySignal'
import { egress } from '@gugu/core/shared/egress'
import { withinCredentialDeadline } from '../foundation/platform-credential/platform-credential-proxy'
import { IMAGE_ROUTE, imageContentType, type GeneratedImage, type SessionImageGeneration } from '../mcp/gugu-image-generation'
import { credentialForRuntimeRequest, heldPlatformModelForSession, platformToolRelayForSession } from './sessionpage-platform-model'
import { platformToolFailure } from './platform-tool-failure'

const MAX_IMAGE_BYTES = 20 * 1024 * 1024

/**
 * generate_image on the session's platform lease: the image route its ticket grants (`callable_routes`), with the model
 * the ticket names there — the gateway decides which model that is, so changing the upstream changes no client.
 */
export function platformImageGenerationForSession(sessionId: string): SessionImageGeneration {
  const model = () => heldPlatformModelForSession(sessionId)?.modelCapability?.platformCallableRoutes?.[IMAGE_ROUTE]?.[0]
  const relay = () => {
    const granted = model()
    return granted ? platformToolRelayForSession(sessionId, IMAGE_ROUTE, [granted]) : undefined
  }
  return {
    available: () => !!relay(),
    run: async ({ prompt, size }, requestSignal) => {
      const granted = model()
      if (!granted || !relay()) throw new Error('The current platform session does not grant image generation')
      const signal = anySignal([requestSignal, AbortSignal.timeout(180_000)])
      signal.throwIfAborted()
      const token = await withinCredentialDeadline(credentialForRuntimeRequest(sessionId))
      const baseUrl = relay()
      if (!baseUrl) throw new Error('Platform image generation is no longer available')
      const cancelled = () => platformToolFailure('The picture was cancelled or timed out.', 'may-be-charged', 'Try again.')
      let response: Response
      try {
        response = await egress.fetch(`${baseUrl.replace(/\/$/, '')}${IMAGE_ROUTE}`, {
          method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: granted, prompt, size, n: 1, response_format: 'b64_json' }), signal, redirect: 'error',
          // A picture takes about a minute upstream: egress's 30 s header deadline would cut every one off. The 180 s
          // signal above is this call's only deadline.
          timeoutMs: 0,
        })
      } catch {
        throw signal.aborted ? cancelled() : platformToolFailure('The image service could not be reached.', 'not-charged', 'Try again in a moment.')
      }
      if (!response.ok) {
        void response.body?.cancel().catch(() => {})
        throw platformToolFailure(`The image service refused the request (HTTP ${response.status}).`, 'not-charged',
          'Try again in a moment; if it keeps failing, change the prompt (it may have been refused by moderation).')
      }
      let first: { b64_json?: unknown; url?: unknown } | undefined
      try { first = ((await response.json()) as { data?: { b64_json?: unknown; url?: unknown }[] }).data?.[0] } catch {
        throw signal.aborted ? cancelled() : platformToolFailure('The image service answered with an unreadable result.', 'may-be-charged', 'Try again.')
      }
      const bytes = await pictureBytes(first, signal).catch(() => {
        throw signal.aborted ? cancelled() : platformToolFailure('The image service answered without a picture.', 'may-be-charged', 'Try again.')
      })
      const contentType = imageContentType(bytes)
      if (!contentType) throw platformToolFailure('The image service answered with something that is not a picture.', 'may-be-charged', 'Try again.')
      return { bytes, contentType } satisfies GeneratedImage
    },
  }
}

/** The gateway answers with the picture inline (`b64_json`) or, from some upstreams, a link to it (`url`). */
async function pictureBytes(first: { b64_json?: unknown; url?: unknown } | undefined, signal: AbortSignal): Promise<Uint8Array> {
  if (typeof first?.b64_json === 'string' && first.b64_json) {
    const bytes = new Uint8Array(Buffer.from(first.b64_json, 'base64'))
    if (bytes.length > MAX_IMAGE_BYTES) throw new Error('picture too large')
    return bytes
  }
  if (typeof first?.url === 'string' && /^https:\/\//.test(first.url)) {
    const response = await egress.fetch(first.url, { signal, redirect: 'follow' })
    if (!response.ok) throw new Error(`picture link answered ${response.status}`)
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.length > MAX_IMAGE_BYTES) throw new Error('picture too large')
    return bytes
  }
  throw new Error('no picture in the answer')
}
