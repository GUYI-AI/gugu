import { EXPERT_FACE_COLORS } from '../assets/expert-faces/colors'

// A market expert's face: an invented person dressed for the job, cut out (256 px, transparent), on a disc of its own colour.
// Inlined: the picture goes into an SVG and onto a canvas, neither of which may load a file.
const PICTURES = import.meta.glob('../assets/expert-faces/*.webp', { eager: true, query: '?inline', import: 'default' }) as Record<string, string>

export type ExpertFace = { picture: string; color: string; portrait: string }

function portrait(picture: string, color: string): string {
  // The faint rim keeps a pale disc's edge visible on a white page.
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><rect width="256" height="256" fill="${color}"/>`
    + `<image href="${picture}" width="256" height="256"/><circle cx="128" cy="128" r="127" fill="none" stroke="black" stroke-opacity=".1" stroke-width="2"/></svg>`)}`
}

const FACES: Readonly<Record<string, ExpertFace>> = Object.fromEntries(Object.entries(EXPERT_FACE_COLORS).map(([slug, color]) => {
  const picture = PICTURES[`../assets/expert-faces/${slug}.webp`]!
  return [slug, { picture, color, portrait: portrait(picture, color) }]
}))

/** The face of the market's expert `slug`, the person alone (`picture`) and on its disc (`portrait`); null for an account's own expert. */
export function expertFace(slug: string | null): ExpertFace | null {
  return (slug && FACES[slug]) || null
}
