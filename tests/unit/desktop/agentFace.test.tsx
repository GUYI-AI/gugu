// @vitest-environment jsdom
// gugu-dev#2304 — the face of an agent whose identity may not exist yet: what stands in its place, and when the real
// face takes that place over. Both #4719's sidebar row and design B's "Assigned to" draw it through this component.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const identities = vi.hoisted(() => new Map<string, { avatar: string | null; display_name: string }>())
vi.mock('@/lib/avatarIdentity', () => ({ useAvatarIdentity: (id: string) => identities.get(id) ?? null }))

const { AgentFace } = await import('../../../apps/desktop/src/components/AgentFace')

/**
 * Every picture decodes when its test says so, as a browser decodes one off the network. jsdom's images have no
 * `decode` at all, so it is defined here: the browsers the app runs on do have it, and that is the path to test.
 */
let decoded: (() => void)[] = []
let decodes: () => Promise<void> = () => new Promise<void>((resolve) => decoded.push(resolve))
beforeEach(() => {
  identities.clear()
  decoded = []
  decodes = () => new Promise<void>((resolve) => decoded.push(resolve))
  Object.defineProperty(Image.prototype, 'decode', { configurable: true, writable: true, value: () => decodes() })
})
afterEach(() => { delete (Image.prototype as Partial<HTMLImageElement>).decode })

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

const draw = (agentUserId: string | null) => act(() => root.render(<AgentFace agentUserId={agentUserId} name="Release notes" size={40} />))
const placeholder = () => host.querySelector('[data-unknown]')
/** The face has finished fading in: the browser announces the end of `.gg-face-in` (jsdom runs no animations). */
const fadeIn = () => host.querySelector('.gg-face-in')?.dispatchEvent(new Event('animationend', { bubbles: true }))
/** The face's box is always in flow to hold the place open; `drawn` = its own face is being shown. */
const faceSlot = () => host.querySelector('[data-agent-face]') as HTMLElement | null
const shown = () => faceSlot()?.dataset.agentFace === 'drawn'

describe('an agent\'s face before its identity exists', () => {
  it('holds the place with the read model\'s placeholder, in the avatar shape and covering the whole face', async () => {
    await draw(null)
    const standing = placeholder() as HTMLElement | null
    expect(standing).not.toBeNull()
    // It covers the box the face holds open, ❌ a size of its own to keep in step with the face's (@@@ui-ruler: classes).
    for (const covering of ['absolute', 'inset-0', 'h-full', 'w-full', 'gg-avatar-shape']) {
      expect(standing!.className, covering).toContain(covering)
    }
    expect(shown(), 'no face of its own to draw yet').toBe(false)
    expect(faceSlot()!.className, 'its box is held open, nothing of it drawn').toContain('invisible')
  })

  it('a default face waits for its bundled image before fading in, so it arrives at once', async () => {
    identities.set('agent-1', { avatar: null, display_name: 'Release notes' })
    await draw('agent-1')
    expect(shown()).toBe(false)
    await act(async () => { decoded.forEach((resolve) => resolve()) })
    expect(shown()).toBe(true)
    // Drawn over the placeholder; the placeholder goes when the face has finished fading in.
    expect(placeholder()).not.toBeNull()
    await act(async () => { fadeIn() })
    expect(placeholder()).toBeNull()
  })

  // @@@face-has-pixels — never a frame with neither, and the placeholder is never taken away early.
  it('a face with a picture waits for the picture, then fades in over the placeholder', async () => {
    identities.set('agent-1', { avatar: 'https://example.test/face.png', display_name: 'Release notes' })
    await draw('agent-1')
    expect(placeholder(), 'the picture has not decoded yet').not.toBeNull()
    expect(shown(), 'not drawn until the picture can be painted').toBe(false)

    await act(async () => { decoded.forEach((resolve) => resolve()) })
    expect(shown(), 'the face is drawn once its picture can be painted').toBe(true)
    expect(placeholder(), 'and over the placeholder, which is still there').not.toBeNull()

    await act(async () => { fadeIn() })
    expect(placeholder()).toBeNull()
    expect(shown()).toBe(true)
  })

  it('a picture that never loads still gives the place a face, ❌ a placeholder for good', async () => {
    identities.set('agent-1', { avatar: 'https://example.test/gone.png', display_name: 'Release notes' })
    decodes = () => Promise.reject(new Error('404'))
    await draw('agent-1')
    await act(async () => { await Promise.resolve() })
    await act(async () => { fadeIn() })
    expect(placeholder(), 'a picture that never loads still gives up the placeholder').toBeNull()
    expect(shown()).toBe(true)
  })
})
