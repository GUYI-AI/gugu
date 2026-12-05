import { useEffect, useMemo, useState } from 'react'
import { agentBeamSvg } from '@gugu/core/shared/ui/agentFace.mjs'
import { useAvatarTheme } from '../lib/avatarTheme'
import type { Expert } from '../lib/experts'
import { EXPERT_FACE_COLORS } from '../assets/expert-faces/colors'

// A market expert's face (Notionists by Zoish, CC0) on the agent avatar's base: its colour behind a turned rounded body.
// Faces load on first use, one file each; an account's own expert (no slug) shows the beam seeded by its id.
// Not eager (420 KB together), so each entry is a loader; this repo's glob typing describes only eager globs.
const FACE_FILES = import.meta.glob('../assets/expert-faces/*.svg', { query: '?raw', import: 'default' }) as unknown as Record<string, () => Promise<string>>
const faces = new Map<string, Promise<string>>()
function loadFace(slug: string): Promise<string> | null {
  const file = FACE_FILES[`../assets/expert-faces/${slug}.svg`]
  if (!file) return null
  let face = faces.get(slug)
  if (!face) { face = file(); faces.set(slug, face) }
  return face
}

function expertFaceSvg(face: string, [background, body]: readonly [string, string]): string {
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

const dataUrl = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`

export function ExpertAvatar({ expert, size }: { expert: Pick<Expert, 'id' | 'slug' | 'name'>; size: number }) {
  const theme = useAvatarTheme()
  const colors = expert.slug ? EXPERT_FACE_COLORS[expert.slug] : undefined
  const [face, setFace] = useState<{ slug: string; svg: string } | null>(null)
  useEffect(() => {
    if (!expert.slug || !colors) return
    let live = true
    const slug = expert.slug
    void loadFace(slug)?.then((svg) => { if (live) setFace({ slug, svg }) }, (error: unknown) => {
      console.error(`[ExpertAvatar] failed to load the face of ${slug}`, error)
    })
    return () => { live = false }
  }, [expert.slug, colors])
  const src = useMemo(() => {
    if (!colors) return dataUrl(agentBeamSvg(expert.id, theme))
    return face?.slug === expert.slug ? dataUrl(expertFaceSvg(face.svg, colors[theme])) : null
  }, [colors, expert.id, expert.slug, face, theme])
  const style = { width: size, height: size, borderRadius: '50%', flex: 'none', display: 'block' } as const
  return src
    ? <img src={src} alt={expert.name} draggable={false} data-expert-avatar style={style} />
    : <span data-expert-avatar style={{ ...style, background: colors?.[theme][0] }} aria-label={expert.name} />
}
