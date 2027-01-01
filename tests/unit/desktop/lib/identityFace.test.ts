import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { personAvatarSvg } from '@gugu/core/shared/ui/personAvatar'
import { faceImageUrl, identityFace, svgImageUrl } from '../../../../apps/desktop/src/lib/identityFace'

const upload = 'https://db.test/storage/v1/object/public/avatars/'
const look = upload + 'agent-look/v1/mint.webp?rest=happy'
const preset = './assets/app/gugu-icon-512.png'
const provider = 'https://example.test/photo.jpg?size=64'
const face = (type: 'human' | 'agent', avatar: string | null, id = 'u1') =>
  faceImageUrl(identityFace({ id, type, avatar }), 'test', { name: '周远', theme: 'light' })

afterEach(() => vi.unstubAllGlobals())

it('pins the assignment and resolves it from the web root or beside the packaged index', () => {
  vi.stubGlobal('window', { location: new URL('https://example.test/chats/open/id') })
  expect(face('agent', null, 'agent-plain')).toBe('/assets/faces/agent/168.webp')
  vi.stubGlobal('window', { location: new URL('file:///opt/app/dist/index.html') })
  expect(face('agent', null, 'agent-plain')).toBe('./assets/faces/agent/168.webp')
})

it('draws a person as their name on the colour of their id, and refuses to without the name', () => {
  expect(face('human', null)).toBe(svgImageUrl(personAvatarSvg({ id: 'u1', name: '周远', theme: 'light', px: 256 })))
  expect(face('human', null, 'u2')).not.toBe(face('human', null))
  expect(() => faceImageUrl(identityFace({ id: 'u1', type: 'human', avatar: null }), 'test')).toThrow(/needs their name/)
})

it('ships all 224 agent assignments as 256px WebP', () => {
  const paths = new Set(Array.from({ length: 4096 }, (_, i) => face('agent', null, String(i))))
  expect(paths.size).toBe(224)
  for (let n = 1; n <= 224; n++) {
    const path = '/assets/faces/agent/' + String(n).padStart(3, '0') + '.webp'
    expect(paths.has(path)).toBe(true)
    const bytes = readFileSync(join('apps/desktop/public', path))
    expect(bytes.toString('ascii', 8, 16)).toBe('WEBPVP8 ')
    expect([bytes.readUInt16LE(26), bytes.readUInt16LE(28)]).toEqual([256, 256])
  }
})

it.each(['human', 'agent'] as const)('preserves %s uploads and replaces stored system looks and local presets', type => {
  for (const avatar of [look, preset, '/assets/app/gugu-mark-transparent.png']) {
    expect(face(type, avatar)).toBe(face(type, null))
  }
  for (const avatar of [upload + 'owner.old.png', upload + 'owner.agent-nonce.webp?x=1', 'blob:preview', 'data:image/png;base64,AA==']) {
    expect(face(type, avatar)).toBe(avatar)
  }
})

it('replaces external sign-up pictures only for people and leaves the source intact', () => {
  const person = { id: 'u1', type: 'human' as const, avatar: provider }
  expect(identityFace(person)).toEqual({ kind: 'human', id: 'u1' })
  expect(person.avatar).toBe(provider)
  expect(face('human', provider + '&next=/object/public/avatars/a')).toBe(face('human', null))
  expect(face('agent', provider)).toBe(provider)
  for (const avatar of [provider, look, preset]) {
    expect(identityFace({ id: 'market', type: 'expert', avatar })).toEqual({ kind: 'picture', url: avatar })
    expect(identityFace({ id: 'room', type: 'group', avatar })).toEqual({ kind: 'picture', url: avatar })
  }
  expect(identityFace({ id: 'room', type: 'group', avatar: null })).toEqual({ kind: 'group', id: 'room' })
})

it('requires a stable identity for a default and preserves malformed sentinels as errors', () => {
  expect(identityFace({ id: ' ', type: 'agent', avatar: preset })).toMatchObject({ reason: 'missing-id' })
  expect(identityFace({ id: 'id', type: undefined, avatar: null })).toMatchObject({ reason: 'unknown-type' })
  expect(identityFace({ id: 'id', type: 'human', avatar: 'undefined' })).toMatchObject({ reason: 'invalid' })
})
