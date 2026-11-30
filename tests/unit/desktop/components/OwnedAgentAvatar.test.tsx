// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// An agent's face, as a group's: its owner clicks it to change it (owner 11-30); one shared with them stays only a face;
// the assistant's face is its 形象, so a click opens the studio.
const state = vi.hoisted(() => ({
  viewer: 'owner-1' as string | null,
  assistant: false,
  change: vi.fn(async (_agentId: string, _file: File | null) => {}),
  shellActions: true,
  notify: vi.fn(),
  openScreen: vi.fn(),
}))
vi.mock('react-i18next', async (original) => ({ ...(await original<typeof import('react-i18next')>()), useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../../../../apps/desktop/src/lib/selfIdentityBridge', () => ({ readSelfIdentityBridge: () => ({ getSnapshot: () => (state.viewer ? { userId: state.viewer } : null), subscribe: () => () => {} }) }))
vi.mock('../../../../apps/desktop/src/lib/assistantShellBridge', () => ({ readAssistantShellBridge: () => ({ getActions: () => (state.shellActions ? { changeAgentAvatar: state.change } : null) }) }))
vi.mock('../../../../apps/desktop/src/lib/notices', () => ({ notify: state.notify }))
vi.mock('../../../../apps/desktop/src/lib/userFacingError', () => ({ messageForUser: String }))
vi.mock('../../../../apps/desktop/src/lib/assistantAppHost', () => ({ openAssistantScreen: state.openScreen }))
vi.mock('../../../../apps/desktop/src/lib/avatarIdentity', () => ({ useIsAssistantAvatar: () => state.assistant }))
vi.mock('../../../../apps/desktop/src/components/Avatar', () => ({ Avatar: ({ avatarUrl }: { avatarUrl: string | null }) => <span data-face={avatarUrl ?? 'default'} /> }))

const { OwnedAgentAvatar } = await import('../../../../apps/desktop/src/components/contacts/OwnedAgentAvatar')

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  state.viewer = 'owner-1'
  state.assistant = false
  state.shellActions = true
  for (const mock of [state.change, state.notify, state.openScreen]) mock.mockClear()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  document.body.innerHTML = ''
})

const draw = (props: Partial<Parameters<typeof OwnedAgentAvatar>[0]> = {}) => act(async () => root.render(
  <OwnedAgentAvatar agentId="agent-1" name="Codex 5" avatar="https://cdn/old.png" ownerUserId="owner-1" size={44} {...props} />))
const face = () => container.querySelector<HTMLElement>('[data-testid="agent-avatar"]')!

it('its owner: the face is a button; a picture dropped on it is written at once by the shell', async () => {
  await draw()
  expect(face().tagName).toBe('BUTTON')
  const file = new File(['png'], 'me.png', { type: 'image/png' })
  const drop = new Event('drop', { bubbles: true }) as Event & { dataTransfer: { files: File[] } }
  Object.defineProperty(drop, 'dataTransfer', { value: { files: [file] } })
  await act(async () => { face().dispatchEvent(drop) })
  expect(state.change).toHaveBeenCalledExactlyOnceWith('agent-1', file)
  expect(state.notify).toHaveBeenCalledWith(expect.objectContaining({ tier: 'success' }))
})

it('its owner: a click opens 「修改头像」, whose reset clears the picture', async () => {
  await draw()
  await act(async () => face().click())
  const reset = document.querySelector<HTMLButtonElement>('[data-testid="agent-avatar-reset"]')!
  expect(document.querySelector('[data-testid="agent-avatar-editor"]')).not.toBeNull()
  await act(async () => reset.click())
  expect(state.change).toHaveBeenCalledExactlyOnceWith('agent-1', null)
})

it('an agent shared with the viewer, or removed, is only a face', async () => {
  await draw({ ownerUserId: 'someone-else' })
  expect(face().tagName).toBe('SPAN')
  await draw({ removed: true })
  expect(face().tagName).toBe('SPAN')
  state.viewer = null
  await draw()
  expect(face().tagName).toBe('SPAN')
})

it('the assistant: a click opens its 形象 studio, never the upload sheet', async () => {
  state.assistant = true
  await draw()
  await act(async () => face().click())
  expect(state.openScreen).toHaveBeenCalledExactlyOnceWith('look', 'owner-1')
  expect(document.querySelector('[data-testid="agent-avatar-editor"]')).toBeNull()
  const openLook = vi.fn()
  await draw({ openLook })
  await act(async () => face().click())
  expect(openLook).toHaveBeenCalledOnce()
})

it('without the shell to make it (no actions lent), the change is said to have failed', async () => {
  state.shellActions = false
  await draw()
  await act(async () => face().click())
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="agent-avatar-reset"]')!.click())
  expect(state.notify).toHaveBeenCalledWith(expect.objectContaining({ tier: 'error', description: 'Error: Changing an agent avatar is not available here' }))
})
