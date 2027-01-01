// An App page's member faces (画廊车道 §6): `getContext().chat.members[].avatar` is the face this host already draws for
// someone (`faceImageUrl` of their `identityFace`: their upload, else their default face), made small — 128px, twice the largest App avatar
// (`--em-avatar-lg` 64), WebP — as a `data:` URL, which the App's CSP already lets in (`app-csp.ts` img-src). Drawn
// here, in a renderer: the phone's host calls it, and the desktop's main process asks the window for it.
import { readAvatarTheme } from '../avatarTheme'
import { faceImageUrl, identityFace } from '../identityFace'
import { readIdentityDirectoryBridge } from '../identityDirectoryBridge'
import { redrawImage } from '../redrawImage'

const SIZE = 128
/**
 * How long a face may take. A draw still pending after this is given up on (null) and not kept, so the next one asked for
 * draws again — a promise that never settles, cached, would hold every later notification of this face at "unavailable".
 */
const DRAW_DEADLINE_MS = 20_000

// A new upload has a new URL. Identities assigned the same local image can share its bitmap.
const drawn = new Map<string, Promise<string | null>>()

/**
 * Someone's face for an App page: their upload, else their default face as every surface draws it
 * (`identityFace`). Null when it cannot be drawn — an upload that does not load stays a failure, not
 * a default face over it (`identityFace`) — and drawn again the next time it is asked.
 */
export function memberFace(id: string, avatar: string | null): Promise<string | null> {
  const directory = readIdentityDirectoryBridge()
  const identity = directory?.getSnapshot()?.[id]
  if (!identity) { directory?.ensure([id]); return Promise.resolve(null) }
  const who = identityFace({ id, avatar, type: identity.type })
  const key = faceImageUrl(who, 'App member face', { name: identity.display_name, theme: readAvatarTheme() })
  if (!key) return Promise.resolve(null)
  const known = drawn.get(key)
  if (known) return known
  const face = withDeadline(redrawImage(key, { size: SIZE, fit: 'cover', type: 'image/webp', quality: 0.8 }))
  drawn.set(key, face)
  // Only this draw's own entry goes: a newer one under the same key stays.
  void face.then((url) => { if (url === null && drawn.get(key) === face) drawn.delete(key) })
  return face
}

/** These people's faces, by id — none for whom one could not be drawn. */
export async function memberFaces(people: readonly { id: string; avatar: string | null }[]): Promise<Record<string, string>> {
  const faces = await Promise.all(people.map(async ({ id, avatar }) => [id, await memberFace(id, avatar)] as const))
  return Object.fromEntries(faces.filter((face): face is readonly [string, string] => face[1] !== null))
}

function withDeadline(face: Promise<string | null>): Promise<string | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), DRAW_DEADLINE_MS)
    const settle = (url: string | null) => { clearTimeout(timer); resolve(url) }
    face.then(settle, () => settle(null))
  })
}
