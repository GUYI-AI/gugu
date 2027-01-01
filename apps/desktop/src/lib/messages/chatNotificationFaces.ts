// #3416 The default sources of chatNotificationPresentation: the faces the chat list already draws, as bitmaps an OS
// notification can hold. Nothing here decides whose face it is — `identityFace` does, through `memberFace` for people
// and directly for groups — it only picks the group face's theme and rasterizes what the OS cannot read (SVG).
import type { AvatarTheme } from '@gugu/core/shared/ui/avatarPalette.mjs'
import { groupAvatarColors, groupAvatarSvg, topicBadgeMarkup } from '@gugu/core/shared/ui/groupAvatar'
import { GROUP_MOSAIC_FROM, GROUP_MOSAIC_MEMBERS, groupMosaicSvg } from '@gugu/core/shared/ui/groupMosaic'
import { readAvatarTheme } from '../avatarTheme'
import { readChatSummaries, topicSourceOf } from '../chatSummariesBridge'
import type { PresentationSources } from '../chatNotificationPresentation'
import { groupMosaicTile } from '../groups/groupMosaic'
import { faceImageUrl, identityFace, svgImageUrl } from '../identityFace'
import type { Identity } from '../displayIdentity'
import { readIdentityDirectoryBridge } from '../identityDirectoryBridge'
import { memberFace } from '../memberFaces'
import { redrawImage } from '../redrawImage'
import { heldFirstSeats } from '../rosterChanges'

/** Edge of a drawn face, px: sharp as a conversation icon, a few KB as PNG/WebP. */
const FACE_PX = 192
/** How long a missing identity is asked for before it counts as not known. */
const IDENTITY_WAIT_MS = 4000

/**
 * The members' mosaic the app draws for this group (@@@group-mosaic), from what is held: a notification waits for no read.
 * An SVG loaded as an image loads nothing else, so each picture goes in as a bitmap.
 */
async function groupMosaicFaceSvg(group: { id: string; name: string }, theme: AvatarTheme): Promise<string | null> {
  const people = readIdentityDirectoryBridge()?.getSnapshot()
  const seats = heldFirstSeats(group.id, GROUP_MOSAIC_MEMBERS)
  if (seats.length < GROUP_MOSAIC_FROM) return null
  const tiles = await Promise.all(seats.map(async (id) => {
    const member = people?.[id]
    const tile = member ? groupMosaicTile(member, theme) : null
    if (!member || !tile || 'text' in tile) return tile
    const picture = await memberFace(id, member.avatar)
    return picture === null ? null : { picture }
  }))
  const known = tiles.flatMap(tile => tile ?? [])
  return known.length === seats.length ? groupMosaicSvg({ tiles: known, px: FACE_PX, label: group.name }) : null
}

/**
 * The default group face while its members are not known, its colours written into the SVG: a notification is drawn by the OS, and an SVG loaded as an
 * image cannot see the page's CSS. Seeded by the group's id and named by its first characters, exactly as
 * `Avatar variant="group"` draws it.
 */
export function defaultGroupFaceSvg(group: { id: string; name: string }, theme: AvatarTheme): string {
  return groupAvatarSvg({ ...groupAvatarColors(group.id, theme), text: group.name, px: FACE_PX, label: group.name })
}

const rasterize = (src: string) => redrawImage(src, { size: FACE_PX, fit: 'cover', type: 'image/png' })

/** An identity from the host's directory: at hand, else asked for and awaited (bounded). No directory = not known. */
function identityFromDirectory(id: string): Promise<Identity | null> {
  const bridge = readIdentityDirectoryBridge()
  if (!bridge) return Promise.resolve(null)
  const read = () => bridge.getSnapshot()?.[id] ?? null
  const known = read()
  if (known) return Promise.resolve(known)
  bridge.ensure([id])
  return new Promise((resolve) => {
    const finish = (identity: ReturnType<typeof read>) => { clearTimeout(timer); stop(); resolve(identity) }
    const stop = bridge.subscribe(() => { const found = read(); if (found) finish(found) })
    const timer = setTimeout(() => finish(read()), IDENTITY_WAIT_MS)
  })
}

/** My aliases, for a notification that names someone. Loaded then: the account list, which raises them, loads no contacts code. */
export const readMyAliases = async (): Promise<Record<string, string | null>> => (await import('../contactsReplicas')).contactAliases.fetch()

/**
 * A topic's face: its conversation's face with the # the app draws on it (TopicMark), inside the circle a phone crops a
 * conversation's icon to. `face` is a `data:` URL: an SVG loaded as an image loads nothing else.
 */
function topicFaceSvg(face: string, badge: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${FACE_PX}" height="${FACE_PX}" viewBox="0 0 120 120"><image href="${face}" width="120" height="120"/>`
    + `<svg x="66" y="66" width="42" height="42" viewBox="0 0 24 24">${topicBadgeMarkup(badge)}</svg></svg>`
}

function userFace(identity: { id: string; avatar: string | null }): Promise<string | null> {
  return memberFace(identity.id, identity.avatar)
}

async function roomFace({ id, name, avatar }: { id: string; name: string; avatar: string | null }): Promise<string | null> {
  // An explicit picture that is malformed or does not load is the unavailable state, never the default face
  // (same rule as Avatar: the default stands for an unset picture only).
  const face = identityFace({ id, avatar, type: 'group' })
  if (face.kind !== 'group') {
    const url = faceImageUrl(face, 'chat notification')
    return url ? rasterize(url) : null
  }
  const theme = readAvatarTheme()
  return rasterize(svgImageUrl(await groupMosaicFaceSvg({ id, name }, theme) ?? defaultGroupFaceSvg({ id, name }, theme)))
}

/** A room's face; a topic has none of its own and wears the conversation it came from: a group, or a 1:1's peer. */
async function groupFace(chat: { id: string; name: string; avatar: string | null }): Promise<string | null> {
  const summaries = readChatSummaries()
  const sourceId = summaries && topicSourceOf(summaries, chat.id)
  if (!sourceId) return roomFace(chat)
  const source = summaries.get(sourceId)
  if (!source) return null
  const peer = source.kind === 'dm' ? source.peerUserId : null
  const identity = peer ? await identityFromDirectory(peer) : null
  const face = peer
    ? identity && await userFace(identity)
    : await roomFace({ id: sourceId, name: source.alias || source.name || '', avatar: source.avatar })
  const drawn = face && (face.startsWith('data:') ? face : await rasterize(face))
  return drawn ? rasterize(svgImageUrl(topicFaceSvg(drawn, groupAvatarColors(peer ?? sourceId, readAvatarTheme()).badge))) : null
}

export function createNotificationFaceSources(): PresentationSources {
  return {
    identity: identityFromDirectory,
    alias: async id => (await readMyAliases())[id] ?? null,
    userFace,
    groupFace,
  }
}
