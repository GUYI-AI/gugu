import { useEffect, useMemo, useState } from 'react'
import { agentBeamSvg } from '@gugu/core/shared/ui/agentFace.mjs'
import { useAvatarTheme } from '../lib/avatarTheme'
import type { Expert } from '../lib/experts'
import { EXPERT_FACE_COLORS } from '../assets/expert-faces/colors'
import { expertFaceSvg, loadFace } from '../lib/expertFace'
import { rendererLogger } from '../lib/log'

const log = rendererLogger('expert-avatar')

const dataUrl = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`

export function ExpertAvatar({ expert, size }: { expert: Pick<Expert, 'id' | 'slug' | 'name' | 'avatar'>; size: number }) {
  const theme = useAvatarTheme()
  const colors = expert.slug ? EXPERT_FACE_COLORS[expert.slug] : undefined
  const [face, setFace] = useState<{ slug: string; svg: string } | null>(null)
  useEffect(() => {
    if (!expert.slug || !colors) return
    let live = true
    const slug = expert.slug
    void loadFace(slug)?.then((svg) => { if (live) setFace({ slug, svg }) }, (error: unknown) => {
      log.error({ slug, error }, 'failed to load the face')
    })
    return () => { live = false }
  }, [expert.slug, colors])
  const src = useMemo(() => {
    // Its own picture first (saved with it); then the market's face drawn from its slug; then the beam of its id.
    if (expert.avatar) return expert.avatar
    if (!colors) return dataUrl(agentBeamSvg(expert.id, theme))
    return face?.slug === expert.slug ? dataUrl(expertFaceSvg(face.svg, colors[theme])) : null
  }, [colors, expert.avatar, expert.id, expert.slug, face, theme])
  const box = { width: size, height: size } as const
  const blank = { ...box, background: colors?.[theme][0] }
  return src
    ? <img src={src} alt={expert.name} draggable={false} data-expert-avatar className="block flex-none rounded-full" style={box} />
    : <span data-expert-avatar className="block flex-none rounded-full" style={blank} aria-label={expert.name} />
}
