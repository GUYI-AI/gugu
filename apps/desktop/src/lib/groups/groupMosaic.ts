import { useMemo } from 'react'
import type { AvatarTheme } from '@gugu/core/shared/ui/avatarPalette.mjs'
import { GROUP_MOSAIC_FROM, GROUP_MOSAIC_MEMBERS, type GroupMosaicTile } from '@gugu/core/shared/ui/groupMosaic'
import { personAvatarColor, personAvatarText } from '@gugu/core/shared/ui/personAvatar'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { useAvatarIdentities } from '../avatarIdentity'
import { useChatSummariesSelect } from '../chatSummariesBridge'
import type { Identity } from '../displayIdentity'
import { faceImageUrl, identityFace } from '../identityFace'
import { useFirstSeats, useLookAtRosters } from '../rosterChanges'

/** One member's tile. Null: no face can be told for them. */
export function groupMosaicTile({ id, avatar, type, display_name }: Pick<Identity, 'id' | 'avatar' | 'type' | 'display_name'>, theme: AvatarTheme): GroupMosaicTile | null {
  const face = identityFace({ id, avatar, type })
  if (face.kind === 'human') return { text: personAvatarText(display_name, 1), color: personAvatarColor(id, theme) }
  const picture = face.kind === 'picture' || face.kind === 'agent' ? faceImageUrl(face, 'group mosaic') : null
  return picture === null ? null : { picture }
}

/**
 * @@@group-mosaic - a group with no picture of its own shows the members who joined first. They come from its roster cell
 * (@@@roster-cell: seats in the order they were taken, kept on disk), so the face never waits: null, and the group shows
 * its name, until the seats and everyone in them are known, and for a group I have no seat in.
 */
export function useGroupMosaic(chatId: string, theme: AvatarTheme): readonly GroupMosaicTile[] | null {
  const mine = useChatSummariesSelect(rows => rows.get(chatId)?.kind === 'group')
  const seats = useFirstSeats(mine ? chatId : null, GROUP_MOSAIC_MEMBERS)
  const members = useAvatarIdentities(seats)
  return useMemo(() => {
    if (members.length < GROUP_MOSAIC_FROM) return null
    const tiles = members.flatMap(member => (member && groupMosaicTile(member, theme)) ?? [])
    return tiles.length === members.length ? tiles : null
  }, [members, theme])
}

/** The list reads the seats its groups' faces need in one request, not one for each row scrolled in; none when every group has a picture. */
export function useGroupMosaicRosters(chats: readonly Pick<ChatItem, 'id' | 'kind' | 'avatar'>[]): void {
  useLookAtRosters(useMemo(() => chats.filter(chat => chat.kind === 'group' && !chat.avatar).map(chat => chat.id), [chats]))
}
