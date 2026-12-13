import type { Expert } from './experts'
import { EXPERT_FACE_COLORS } from '../assets/expert-faces/colors'

// A market expert's face (Notionists by Zoish, CC0) on the agent avatar's base: its colour behind a turned rounded body.
// Faces load on first use, one file each; an account's own expert (no slug) shows the beam seeded by its id.
// Not eager (420 KB together), so each entry is a loader; this repo's glob typing describes only eager globs.
const FACE_FILES = import.meta.glob('../assets/expert-faces/*.svg', { query: '?raw', import: 'default' }) as unknown as Record<string, () => Promise<string>>
const faces = new Map<string, Promise<string>>()
export function loadFace(slug: string): Promise<string> | null {
  const file = FACE_FILES[`../assets/expert-faces/${slug}.svg`]
  if (!file) return null
  let face = faces.get(slug)
  if (!face) { face = file(); faces.set(slug, face) }
  return face
}

export function expertFaceSvg(face: string, [background, body]: readonly [string, string]): string {
  return '<svg viewBox="0 0 36 36" fill="none" xmlns="http://www.w3.org/2000/svg" width="256" height="256">'
    + '<mask id="m" maskUnits="userSpaceOnUse" x="0" y="0" width="36" height="36"><rect width="36" height="36" rx="72" fill="#FFFFFF"/></mask>'
    + `<g mask="url(#m)"><rect width="36" height="36" fill="${background}"/>`
    + `<rect x="7" y="8" width="34" height="34" rx="9" transform="rotate(-12 24 25)" fill="${body}"/>${face}</g></svg>`
}

/** A market expert's face as one SVG in the light colours, for a picture that outlives the theme (an agent's avatar); null = no face (an account's own expert). */
export async function expertFacePicture(expert: Pick<Expert, 'slug'>): Promise<string | null> {
  const colors = expert.slug ? EXPERT_FACE_COLORS[expert.slug] : undefined
  const face = expert.slug ? loadFace(expert.slug) : null
  return colors && face ? expertFaceSvg(await face, colors.light) : null
}
