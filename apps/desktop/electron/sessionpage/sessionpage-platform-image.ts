import type { RuntimeAuth } from '@gugu/core'
import { getSupabaseUrl } from '@gugu/core/cloud/config'
import { capabilityOffered } from '@gugu/core/cloud/optionalServices'
import { anySignal } from '@gugu/core/shared/anySignal'
import { egress } from '@gugu/core/shared/egress'
import { invokeMediaModelAccess } from '../model-access'
import {
  IMAGE_EDIT_ROUTE, IMAGE_ROUTE, imageContentType, type GeneratedImage, type ImageResult, type SessionImageGeneration,
} from '../mcp/gugu-image-generation'
import { onAccountToolsTicket } from './account-tools-call'
import { accountToolsAvailable, accountToolsTicket } from './account-tools-ticket'
import { labelAiImage, type DrawAiMark } from './ai-image-label'
import { gatewayRefusal, platformToolFailure } from './platform-tool-failure'

const MAX_IMAGE_BYTES = 20 * 1024 * 1024
/** A black 64×64 PNG, to draw the AI mark on before anything is paid for. */
const BLANK_PICTURE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAAAAACPAi4CAAAAG0lEQVR42u3BgQAAAADDoPlT3+AEVQEAAAB8AxBAAAG9PLePAAAAAElFTkSuQmCC', 'base64')
const CHOOSE = 'Call session_list_models with output_modalities image to see the models and prices available, then choose one, or leave model out to use the default.'

/** media_models for pictures, as model-access answers it. */
type ImageListing = { models?: { id: string; price_cny?: number | null }[]; default?: string | null; max_price_cny?: number | null }

/**
 * generate_image on the account tools ticket (gugu-dev#2548): every session on any harness draws with the login's ticket.
 * The model, its price and the default come from model-access's per-call estimate for this person (the service's rule:
 * the first model by catalog order among those they can call), never from the ticket's route list, whose order is
 * alphabetical. The ticket only says which models it may reach. The call goes to the gateway directly, so the per-call
 * cap the service names is held here, before anything is sent.
 */
export function platformImageGeneration(draw: DrawAiMark): SessionImageGeneration {
  /** The listing, priced for this call: the gateway may price an edit, or another size, differently. */
  const models = async (auth: RuntimeAuth, signal: AbortSignal, call: { size: string; edit: boolean }) =>
    invokeMediaModelAccess(auth, { action: 'media_models', modality: 'image', ...call }, signal)
  return {
    available: accountToolsAvailable,
    run: async ({ prompt, size, model: requested, image, options }, authenticate, requestSignal) => {
      const signal = anySignal([requestSignal, AbortSignal.timeout(180_000)])
      const auth = await authenticate(signal)
      const ticket = await accountToolsTicket(auth, signal)
      if (ticket.spendBlocked) throw new Error(ticket.spendBlocked)
      const { model, price } = chooseModel(await models(auth, signal, { size, edit: !!image }) as ImageListing, requested)
      // Asked before the paid call: a server that cannot answer refuses here, with nothing charged.
      const labelled = await capabilityOffered('ai_content_label')
      const route = image ? IMAGE_EDIT_ROUTE : IMAGE_ROUTE
      if (!ticket.callableRoutes[route]?.includes(model)) {
        throw platformToolFailure(`This account cannot ${image ? 'change pictures' : 'draw pictures'} with ${model}.`, 'not-charged',
          image ? 'Leave image_path out to draw a new picture, or choose another model.' : CHOOSE)
      }
      // The mark goes on after the paid call, on a desktop by the window, which may not be connected. So one is drawn now,
      // while a failure costs nothing.
      if (labelled) await draw(BLANK_PICTURE, 'image/png').catch((error: unknown) => {
        throw platformToolFailure(`No AI-generated mark can be drawn right now, so no picture was made (${error instanceof Error ? error.message : String(error)}).`,
          'not-charged', 'Try again in a moment.')
      })
      signal.throwIfAborted()
      const cancelled = () => platformToolFailure('The picture was cancelled or timed out.', 'may-be-charged', 'Try again.')
      const response = await onAccountToolsTicket(auth, ticket, signal, async ({ token, relayUrl: baseUrl }) => {
        try {
          return await egress.fetch(`${baseUrl.replace(/\/$/, '')}${route}`, {
            ...imageRequestBody(token, { ...options, model, prompt, size }, image),
            signal, redirect: 'error',
            // A picture takes about a minute upstream: egress's 30 s header deadline would cut every one off. The 180 s
            // signal above is this call's only deadline.
            timeoutMs: 0,
          })
        } catch {
          throw signal.aborted ? cancelled() : platformToolFailure('The image service could not be reached.', 'not-charged', 'Try again in a moment.')
        }
      })
      if (!response.ok) throw await gatewayRefusal(response, 'image')
      let first: { b64_json?: unknown; url?: unknown } | undefined
      try { first = ((await response.json()) as { data?: { b64_json?: unknown; url?: unknown }[] }).data?.[0] } catch {
        throw signal.aborted ? cancelled() : platformToolFailure('The image service answered with an unreadable result.', 'may-be-charged', 'Try again.')
      }
      const bytes = await pictureBytes(first, signal).catch(() => {
        throw signal.aborted ? cancelled() : platformToolFailure('The image service answered without a picture.', 'may-be-charged', 'Try again.')
      })
      const contentType = imageContentType(bytes)
      if (!contentType) throw platformToolFailure('The image service answered with something that is not a picture.', 'may-be-charged', 'Try again.')
      const picture = { bytes, contentType }
      if (!labelled) return { ...picture, model, price_cny: price } satisfies ImageResult
      const marked = await labelAiImage(picture, new URL(getSupabaseUrl()).hostname, draw).catch((error: unknown) => {
        throw platformToolFailure(`The picture was drawn but could not be marked as AI-generated, so it was not saved (${error instanceof Error ? error.message : String(error)}).`,
          'may-be-charged', 'Try again.')
      })
      return { ...marked, model, price_cny: price } satisfies ImageResult
    },
  }
}

/** The model a call uses (the one asked for, else the service's default) and its price, held to the listing's cap. */
function chooseModel(listing: ImageListing, requested: string | undefined): { model: string; price: number | null } {
  const offered = listing.models ?? []
  const model = requested ?? listing.default
  if (!model) throw platformToolFailure('No image model is offered to this account.', 'not-charged', 'Image generation is not available here.')
  const chosen = offered.find(one => one.id === model)
  if (!chosen) {
    throw platformToolFailure(`Image model ${model} is not offered to this account; choose one of: ${offered.map(one => one.id).join(', ')}.`,
      'not-charged', CHOOSE)
  }
  const price = chosen.price_cny ?? null
  const cap = listing.max_price_cny ?? null
  if (cap !== null && (price === null || price > cap)) {
    throw platformToolFailure(price === null
      ? `Image model ${model} cannot be estimated, and calls here are capped at ¥${cap}.`
      : `Image model ${model} is estimated at ¥${price}, above the per-call cap of ¥${cap}.`, 'not-charged', CHOOSE)
  }
  return { model, price }
}

/** A new picture is JSON; a change to one is a form, which sets its own Content-Type with its boundary. */
function imageRequestBody(token: string, fields: Record<string, unknown>, image: GeneratedImage | undefined): { method: 'POST'; headers: Record<string, string>; body: string | FormData } {
  if (image) return { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: editForm(fields, image) }
  return {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...fields, n: 1, response_format: 'b64_json' }),
  }
}

/**
 * An edit is multipart, and the gateway's per-channel overrides (size, format) apply to JSON bodies only: a form without
 * them came back at the upstream's own size, as a link, at several times the price. So the form carries them itself.
 */
function editForm(fields: Record<string, unknown>, image: GeneratedImage): FormData {
  const form = new FormData()
  for (const [key, value] of Object.entries(fields)) form.append(key, typeof value === 'string' ? value : JSON.stringify(value))
  form.append('n', '1')
  form.append('response_format', 'b64_json')
  form.append('output_format', 'png')
  form.append('image', new Blob([new Uint8Array(image.bytes)], { type: image.contentType }), `image.${image.contentType.split('/')[1]}`)
  return form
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
