import { useState, useEffect, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { labelOfDisplayStatus } from '@gugu/core/shared/ui/agentConversationStatusModels'
import type { AgentDisplayStatus } from '@gugu/core/shared/types/chat'
import { groupAvatarColors, groupAvatarSvg, topicBadgeMarkup } from '@gugu/core/shared/ui/groupAvatar'
import { groupMosaicSvg } from '@gugu/core/shared/ui/groupMosaic'
import { personAvatarSvg } from '@gugu/core/shared/ui/personAvatar'
import { topicSourceOf, useChatSummariesSelect } from '../lib/chatSummariesBridge'
import { MessageSquare } from '../lib/icons'
import { faceImageUrl, identityFace } from '../lib/identityFace'
import { useAvatarTheme } from '../lib/avatarTheme'
import { useGroupMosaic } from '../lib/groups/groupMosaic'
import { useSeenAtRest } from '../lib/groups/useSeenAtRest'
import { AgentContactStatusMark } from './AgentContactStatusMark'
import { agentStatusHasMark } from '@/lib/agentStatusMark'
import { useAvatarIdentity } from '../lib/avatarIdentity'

export interface AvatarProps {
  name: string
  avatarUrl?: string | null
  // @@@2470 没有自定义头像时的默认脸按这个**稳定身份 key** 生成（调用方传的 id）：智能体的插画、人的底色都由它定，
  // 改名不变；人的脸上写的是他自己的名字。姓名**永远不得**当 seed；未传 key 就不造脸，进可诊断空态。
  seed?: string
  // @@@avatar-xs (#1102) - 18px 超小号,用于「运行中」内联指示器(设计稿 .typing .tav)。
  // @@@1323-m6 兼收数字 px：少数对齐 SSOT 的一次性尺寸(如账户头像 46×46，命名档无 46)，向后兼容。
  size?: 'xs' | 'sm' | 'md' | 'lg' | number
  isAgent?: boolean
  agentStatus?: AgentDisplayStatus
  // A group: `seed` is its chat id. With no
  // picture of its own it shows who joined first (@@@group-mosaic), or `name` in that id's colour while they are not known.
  variant?: 'default' | 'group' | 'expert'
  imageMatteColor?: string
}

export const AVATAR_PX = { xs: 18, sm: 32, md: 40, lg: 64 } as const
// @@@avatar-status-corner - an agent's one status mark, in the avatar's bottom-right corner (AgentContactStatusMark).
// The running glyph has a translucent backing. The static signs and startup arcs sit directly on the face.
const SOLID_MARKS: ReadonlySet<AgentDisplayStatus> = new Set(['needs_user', 'error', 'offline', 'starting', 'resuming'])

function AgentStatusCorner({ status, avatarSize }: { status: AgentDisplayStatus; avatarSize: number }) {
  const { t } = useTranslation('common')
  const size = Math.max(8, Math.min(14, Math.round(avatarSize * 0.34)))
  if (!agentStatusHasMark(status)) return null
  const solid = SOLID_MARKS.has(status)
  const text = t(`agentStatus.${labelOfDisplayStatus(status)}`)
  return (
    <span className={`av-status av-status--${status}${solid ? ' av-status--solid' : ''}`} role="img" aria-label={text} title={text} style={{ '--av-status-size': `${size}px` } as React.CSSProperties}>
      <AgentContactStatusMark tone={status} size={size} className={solid ? undefined : 'av-status__glyph'} />
    </span>
  )
}

/** A face by identity. A topic's chat id is no identity of its own: it is drawn as its TopicMark. */
export function Avatar(props: AvatarProps) {
  const { variant, seed } = props
  const topicOf = useChatSummariesSelect(rows => variant === 'group' && seed ? topicSourceOf(rows, seed) : null)
  return topicOf ? <TopicMark sourceId={topicOf} size={props.size} /> : <Face {...props} />
}

/** A topic wears its source conversation's face with a # in the corner; a source this window does not know of leaves the
 *  plain message mark. */
export function TopicMark({ sourceId, size = 'sm', glyph }: { sourceId?: string | null; size?: AvatarProps['size']; glyph?: number }) {
  const theme = useAvatarTheme()
  const source = useChatSummariesSelect(rows => sourceId ? rows.get(sourceId) : undefined)
  const px = typeof size === 'number' ? size : AVATAR_PX[size]
  const direct = source?.kind === 'dm'
  const seed = direct ? source.peerUserId : sourceId
  // A 1:1 carries no picture of its own: it is the peer's.
  const peer = useAvatarIdentity(direct ? source.peerUserId ?? '' : '')
  if (!source || !seed) {
    // The viewBox pads the glyph's 24 units, so it sits `glyph` px wide (half the shape unless told) in the middle.
    const pad = 12 * (px / (glyph ?? px / 2) - 1)
    return <MessageSquare size={px} viewBox={`${-pad} ${-pad} ${24 + 2 * pad} ${24 + 2 * pad}`} className="gg-avatar-shape shrink-0 bg-[var(--topic-mark-bg)] text-[var(--topic-mark-fg)]" />
  }
  return (
    <span aria-hidden data-topic-face="" className="relative inline-flex shrink-0">
      <Face variant={direct ? 'default' : 'group'} seed={seed} name={source.alias || source.name || ''} avatarUrl={direct ? peer?.avatar : source.avatar} size={px} />
      {/* In a box of its own: a surface that sizes its icon's own svg (a tab's) would blow the badge up over the face. */}
      <span className="gg-topic-badge absolute size-2/5 min-h-2 min-w-2">
        <svg data-topic-badge="" viewBox="0 0 24 24" className="block size-full"
          dangerouslySetInnerHTML={{ __html: topicBadgeMarkup(groupAvatarColors(seed, theme).badge) }} />
      </span>
    </span>
  )
}

function Face({
  name,
  avatarUrl,
  seed,
  size = 'md',
  isAgent,
  agentStatus,
  variant = 'default',
  imageMatteColor,
}: AvatarProps) {
  const theme = useAvatarTheme()
  const [imgFailed, setImgFailed] = useState(false)
  const identityKey = (seed ?? '').trim()
  const { agent, face, url, ownName } = useAvatarFace(identityKey, avatarUrl, variant, isAgent)
  // @@@1482 url 变化时在 render 期重置加载失败态（React 官方「按 prop 变化调整 state」模式，非 useEffect）：
  // 新 url 的第一帧就不带上一张图的失败态，不会先闪一下空态。
  const [trackedUrl, setTrackedUrl] = useState(url)
  if (url !== trackedUrl) {
    setTrackedUrl(url)
    setImgFailed(false)
  }
  const px = typeof size === 'number' ? size : AVATAR_PX[size]
  const box: React.CSSProperties = { width: px, height: px, flexShrink: 0 }

  // An unavailable face (dirty sentinel, missing id) is an explicit empty state; faceImageUrl logs why, once per change.
  // A picture that fails to load is logged by onError below.
  const unavailable = face.kind === 'unavailable' ? face.reason : null
  useEffect(() => {
    if (unavailable) faceImageUrl({ kind: 'unavailable', reason: unavailable, avatar: avatarUrl }, `main avatar "${name || 'unknown'}"`)
  }, [unavailable, avatarUrl, name])

  // The frame anchors the corner mark and leaves it room to paint. The portrait below cuts its own shape.
  const frameStyle: React.CSSProperties = {
    position: 'relative',
    overflow: 'visible',
    width: px,
    height: px,
    flexShrink: 0,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
  }

  const groupFace = face.kind === 'group' || (variant === 'group' && !!identityKey && face.kind === 'picture' && imgFailed)

  return (
    <div style={frameStyle} data-agent={agent ? '' : undefined}>
      {renderPortrait()}
      {agentStatus ? (
        <AgentStatusCorner status={agentStatus} avatarSize={px} />
      ) : null}
    </div>
  )

  function renderPortrait() {
    if (url && !imgFailed) {
      const imgStyle: React.CSSProperties = { ...box, objectFit: 'cover', display: 'block' }
      const matteStyle: React.CSSProperties = { ...box, background: imageMatteColor, display: 'inline-flex' }
      // A tooltip outside the avatar owns the visible name; alt supplies the accessible name.
      const img = <img
        src={url}
        alt={name}
        draggable={face.kind === 'picture' ? undefined : false}
        data-face={face.kind}
        className="gg-avatar-shape"
        style={imgStyle}
        onError={() => { console.error(`[Avatar] failed to load canonical avatar for "${name || 'unknown'}"`); setImgFailed(true) }}
      />
      return imageMatteColor && face.kind === 'picture'
        ? <span data-avatar-matte className="gg-avatar-shape" style={matteStyle}>{img}</span>
        : img
    }
    if (groupFace) return <DefaultGroupFace id={identityKey} name={name} px={px} theme={theme} />
    if (face.kind === 'human') return <DefaultPersonFace id={identityKey} name={ownName ?? name} label={name} px={px} theme={theme} />
    // 外层悬停卡已说名字，再加原生 title 会叠出两个浮层。头像把读屏名字放在 alt。
    // 没设头像是正常空态，只有已设头像加载失败或无效才进错误态。
    const avatarError = imgFailed || (face.kind === 'unavailable' && face.reason === 'invalid')
    const emptyStyle: React.CSSProperties = {
      ...box, borderRadius: 'var(--radius-avatar)', background: 'var(--card)', border: '1px solid var(--border-subtle)',
      display: 'flex', alignItems: 'center', justifyContent: 'center', userSelect: 'none',
    }
    return <span data-avatar-empty data-avatar-error={avatarError ? '' : undefined}
      aria-label={`${name || 'Avatar'} unavailable`} style={emptyStyle} />
  }
}

type DefaultFaceProps = { id: string; name: string; px: number; theme: ReturnType<typeof useAvatarTheme> }

const faceBox = (px: number): React.CSSProperties => ({ width: px, height: px, flexShrink: 0, display: 'block' })

function DefaultGroupFace({ id, name, px, theme }: DefaultFaceProps) {
  const ref = useRef<HTMLSpanElement>(null)
  const tiles = useGroupMosaic(id, theme, useSeenAtRest(ref))
  // Replacing the SVG during a press loses the click.
  const markup = useMemo(() => ({
    __html: tiles ? groupMosaicSvg({ tiles, px, label: name }) : groupAvatarSvg({ ...groupAvatarColors(id, theme), text: name, px, label: name }),
  }), [id, name, px, theme, tiles])
  return <span ref={ref} data-group-face={tiles ? 'members' : 'name'} className={tiles ? 'gg-avatar-shape' : undefined} style={faceBox(px)} dangerouslySetInnerHTML={markup} />
}

function DefaultPersonFace({ id, name, label, px, theme }: DefaultFaceProps & { label: string }) {
  const markup = useMemo(() => ({ __html: personAvatarSvg({ id, name, theme, px, label }) }), [id, name, label, px, theme])
  return <span data-face="human" className="gg-avatar-shape" style={faceBox(px)} dangerouslySetInnerHTML={markup} />
}

function useAvatarFace(
  identityKey: string,
  avatarUrl: AvatarProps['avatarUrl'],
  variant: NonNullable<AvatarProps['variant']>,
  isAgent: AvatarProps['isAgent'],
) {
  const identity = useAvatarIdentity(variant !== 'group' && isAgent !== true ? identityKey : '', { ask: isAgent === undefined })
  const agent = isAgent ?? (identity ? identity.type === 'agent' : undefined)
  // Which face this is: lib/identityFace.ts decides it for every surface; this component only draws it.
  const face = identityFace({ id: identityKey, avatar: avatarUrl, type: variant !== 'default' ? variant : agent === undefined ? undefined : agent ? 'agent' : 'human' })
  const url = face.kind === 'picture' || face.kind === 'agent' ? faceImageUrl(face, 'avatar') : null
  // Their own name, not my alias for them: the face is the same for everyone.
  return { agent, face, url, ownName: identity?.display_name }
}
