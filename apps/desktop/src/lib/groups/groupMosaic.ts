import { useMemo } from 'react'
import type { AvatarTheme } from '@gugu/core/shared/ui/avatarPalette.mjs'
import { GROUP_MOSAIC_FROM, type GroupMosaicTile } from '@gugu/core/shared/ui/groupMosaic'
import { personAvatarColor, personAvatarText } from '@gugu/core/shared/ui/personAvatar'
import { useAvatarIdentities } from '../avatarIdentity'
import { useChatSummariesSelect } from '../chatSummariesBridge'
import type { Identity } from '../displayIdentity'
import { faceImageUrl, identityFace } from '../identityFace'
import { useReplica, valueOf } from '../replica'
import { groupFirstSeats } from './groupFirstSeats'

/** One member's tile. Null: no face can be told for them. */
export function groupMosaicTile({ id, avatar, type, display_name }: Pick<Identity, 'id' | 'avatar' | 'type' | 'display_name'>, theme: AvatarTheme): GroupMosaicTile | null {
  const face = identityFace({ id, avatar, type })
  if (face.kind === 'human') return { text: personAvatarText(display_name, 1), color: personAvatarColor(id, theme) }
  const picture = face.kind === 'picture' || face.kind === 'agent' ? faceImageUrl(face, 'group mosaic') : null
  return picture === null ? null : { picture }
}

const NO_SEATS: readonly string[] = []

/**
 * @@@group-mosaic - a group with no picture of its own shows the members who joined first (@@@group-first-seats), read
 * while `seen`. The face never waits: null, and the group shows its name, until the seats and everyone in them are known,
 * when they cannot be read, and for a group I have no seat in.
 */
export function useGroupMosaic(chatId: string, theme: AvatarTheme, seen: boolean): readonly GroupMosaicTile[] | null {
  const mine = useChatSummariesSelect(rows => rows.get(chatId)?.kind === 'group')
  const seats = valueOf(useReplica(groupFirstSeats, mine ? [chatId] : null, { read: seen })) ?? NO_SEATS
  const members = useAvatarIdentities(seats)
  return useMemo(() => {
    if (members.length < GROUP_MOSAIC_FROM) return null
    const tiles = members.flatMap(member => (member && groupMosaicTile(member, theme)) ?? [])
    return tiles.length === members.length ? tiles : null
  }, [members, theme])
}
