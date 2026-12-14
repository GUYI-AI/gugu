import { useEffect, useMemo, useState } from 'react'
import { Avatar } from './Avatar'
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
  const [face, setFace] = useState<{ slug: string; svg: string | null } | null>(null)
  useEffect(() => {
    if (expert.avatar || !expert.slug || !colors) return
    let live = true
    const slug = expert.slug
    void Promise.resolve(loadFace(slug)).then((svg) => { if (live) setFace({ slug, svg }) }, (error: unknown) => {
      if (live) setFace({ slug, svg: null })
      log.error({ slug, error }, 'failed to load the face')
    })
    return () => { live = false }
  }, [expert.avatar, expert.slug, colors])
  const src = useMemo(() => {
    if (expert.avatar || !colors || !face?.svg || face.slug !== expert.slug) return expert.avatar
    return dataUrl(expertFaceSvg(face.svg, colors[theme]))
  }, [colors, expert.avatar, expert.slug, face, theme])
  if (!expert.avatar && colors && face?.slug !== expert.slug) {
    return <span data-expert-avatar className="block flex-none rounded-full" style={{ width: size, height: size, background: colors[theme][0] }} aria-label={expert.name} />
  }
  return (
    <div data-expert-avatar className="flex flex-none" onDragStart={event => event.preventDefault()}>
      <Avatar name={expert.name} seed={expert.id} avatarUrl={src} isAgent size={size} />
    </div>
  )
}
