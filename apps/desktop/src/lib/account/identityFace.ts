// One decision for Avatar and the image-only surfaces (poster, delivery, App pages and notifications).
import { managedAgentAvatarPath } from '@gugu/core/cloud/agentAvatar'
import { hash32 } from '@gugu/core/shared/ui/avatarPalette.mjs'
import { isLookAvatarUrl } from '@gugu/core/shared/ui/agentFace.mjs'
import { normalizeAvatarUrl, reportInvalidAvatarUrl } from '@gugu/core/shared/ui/avatarUrl'
import { publicAssetPath } from '@gugu/core/shared/ui/publicAssets'

type FaceIdentity = {
  id: string | null | undefined
  avatar: string | null | undefined
  /** undefined = the directory has not said yet. */
  type: 'human' | 'agent' | 'group' | 'expert' | undefined
}

type Face =
  | { kind: 'picture'; url: string }
  | { kind: 'human'; id: string }
  | { kind: 'agent'; id: string }
  | { kind: 'group'; id: string }
  | { kind: 'unavailable'; reason: 'invalid' | 'missing-id' | 'unknown-type'; avatar: string | null | undefined }

// This is display policy only. Registration copies a provider URL. Profile edits upload to the
// avatars bucket. There is no origin flag, so legacy external human URLs count as provider photos,
// and old expert pictures copied into an agent's uploads are indistinguishable from manual edits.
function isSystemPicture(avatar: string, type: FaceIdentity['type']): boolean {
  if (type === 'group' || type === 'expert') return false
  if (avatar.startsWith('./assets/') || avatar.startsWith('/assets/') || isLookAvatarUrl(avatar)) return true
  if (type === 'agent' || !/^https?:\/\//i.test(avatar)) return false
  // Until the type arrives, don't briefly load a provider photo. Ignore query strings when checking the bucket.
  return !managedAgentAvatarPath(avatar.split(/[?#]/, 1)[0])
}

export function identityFace({ id: rawId, avatar: raw, type }: FaceIdentity): Face {
  const id = (rawId ?? '').trim()
  const avatar = normalizeAvatarUrl(raw)
  if (raw != null && avatar == null) return { kind: 'unavailable', reason: 'invalid', avatar: raw }
  if (avatar && !isSystemPicture(avatar, type)) return { kind: 'picture', url: avatar }
  if (!id) return { kind: 'unavailable', reason: 'missing-id', avatar: raw }
  if (type === 'human') return { kind: 'human', id }
  if (type === 'group') return { kind: 'group', id }
  if (type === 'agent' || type === 'expert') return { kind: 'agent', id }
  return { kind: 'unavailable', reason: 'unknown-type', avatar: raw }
}

// C series, in ascending source-number order, gaps removed. Slots 001–224 are permanent.
// Append only. Never reorder or reuse a slot. Keep this divisor fixed even when adding
// files: changing it or the hash would reassign existing accounts on every device.
const ORIGINAL_FACE_COUNT = 224

function bundledFace(kind: 'agent' | 'human', index: number) {
  return publicAssetPath(`/assets/faces/${kind}/${String(index + 1).padStart(3, '0')}.webp`)
}

/** The creation picker uses the same artwork without inventing an account ID. */
export const agentFaceChoices = Array.from({ length: ORIGINAL_FACE_COUNT }, (_, index) => bundledFace('agent', index))

/** Groups draw their own themed SVG. Other defaults depend only on the stable account id. */
export function faceImageUrl(face: Face, surface: string): string | null {
  switch (face.kind) {
    case 'picture': return face.url
    case 'human':
    case 'agent': return bundledFace(face.kind, hash32(face.id) % ORIGINAL_FACE_COUNT)
    case 'group': throw new Error(`[Avatar] a default group face is drawn with the page's theme colours, not as an image (${surface})`)
    case 'unavailable':
      if (face.reason === 'invalid') reportInvalidAvatarUrl(face.avatar, surface)
      if (face.reason === 'missing-id') console.error(`[Avatar] missing identity key at ${surface} — a default face needs a stable id; display name must never seed it`)
      return null
  }
}
