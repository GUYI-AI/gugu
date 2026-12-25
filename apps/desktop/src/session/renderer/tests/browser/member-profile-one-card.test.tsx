import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { platform } from '@/platform'
import { page } from 'vitest/browser'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import type { MemberProfileCardModel } from '@/components/MemberProfileCard'
import '@/i18n/registerContactsCatalog'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'
import '@renderer/index.css'

vi.mock('@gugu/core/cloud/config', async (original) => ({ ...(await original<object>()), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key' }))
const { MemberProfileCard } = await import('@/components/MemberProfileCard')
let harness: ReturnType<typeof createReactHarness>
afterEach(() => harness?.cleanup())

const person = { id: 'person', guguNumber: 115377, displayName: 'A person', avatar: null, email: null, type: 'human', role: 'member', profileScope: 'group', membership: 'current' } as MemberProfileCardModel
const agent = { id: 'agent', guguNumber: 120001, displayName: 'One word reply test agent', avatar: null, email: null, type: 'agent', role: 'member', profileScope: 'group', membership: 'current', ownerUserId: 'someone-else', ownerDisplayName: 'Owner' } as MemberProfileCardModel

async function card(member: MemberProfileCardModel) {
  harness?.cleanup()
  harness = createReactHarness()
  harness.container.className = 'gugu-skin emlight'
  await renderWithAppProviders(harness, <MemberProfileCard member={member} onWhisper={() => {}} onFindMessages={() => {}} />)
  const root = harness.container.querySelector<HTMLElement>('.gg-pop')!
  const actions = [...root.querySelectorAll<HTMLElement>('.gg-pop-pacts button')]
  const grid = root.querySelector('.gg-pop-pacts > div')!.getBoundingClientRect()
  return {
    spare: actions.length ? [Math.round(actions[0].getBoundingClientRect().left - grid.left), Math.round(grid.right - actions.at(-1)!.getBoundingClientRect().right)] : [],
    width: root.getBoundingClientRect().width,
    actions: actions.map((b) => ({ text: b.textContent, height: Math.round(b.getBoundingClientRect().height), width: Math.round(b.getBoundingClientRect().width), svg: b.querySelector('svg')?.getAttribute('data-icon') ?? b.querySelector('svg')?.innerHTML.length })),
    fields: [...root.querySelectorAll<HTMLElement>('[data-profile-field]')].map((f) => f.dataset.profileField),
  }
}

it('a person and an agent in a group get the same card: width, action layout and icons', async () => {
  await page.viewport(1100, 800)
  const p = await card(person)
  const a = await card(agent)
  expect(a.width).toBe(p.width)
  // Whisper and Find messages are the same buttons and glyphs for both kinds; the row is shared equally, so its width follows the count.
  const look = (one: typeof p) => one.actions.slice(0, 2).map(({ text, height, svg }) => ({ text, height, svg }))
  expect(look(a)).toEqual(look(p))
  // However many there are, they share the whole row: no empty place at its end.
  for (const one of [a, p]) expect(one.spare).toEqual([0, 0])
  for (const one of [a, p]) expect(Math.max(...one.actions.map(b => b.width)) - Math.min(...one.actions.map(b => b.width))).toBeLessThanOrEqual(1)
  // Rows stay per kind (@@@1344(a)): a person in a group shows Group role and Gugu ID, an agent in a group does not.
  expect(p.fields).toEqual(expect.arrayContaining(['role', 'id']))
  expect(a.fields).not.toContain('role')
  expect(a.fields).not.toContain('id')
})

it("someone else's agent has no Share; a person's Share sits on the Gugu ID row", async () => {
  await page.viewport(1100, 800)
  const share = () => harness.container.querySelector('[data-profile-field="id"] [data-testid="member-profile-share-button"]')
  const p = await card(person)
  expect(share()?.getAttribute('aria-label')).toBe('Share')
  const a = await card(agent)
  expect(share()).toBeNull()
  expect(p.actions.map((b) => b.text)).toEqual(['Whisper', 'Search'])
  expect(a.actions.map((b) => b.text)).toEqual(['Whisper', 'Search'])
})

it('pressing the Gugu ID copies it, and only the share icon opens the share image', async () => {
  await page.viewport(1100, 800)
  await card(person)
  const write = vi.spyOn(platform, 'writeClipboardText').mockResolvedValue(undefined)
  const row = harness.container.querySelector<HTMLElement>('[data-profile-field="id"]')!
  // Whatever holds the digits, pressing them is pressing that element.
  const number = [row, ...row.querySelectorAll<HTMLElement>('*')].find((el) => [...el.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent === '115377'))!
  const share = row.querySelector<HTMLElement>('[data-testid="member-profile-share-button"]')!
  const shared = () => document.body.querySelector('[role="dialog"]')
  // The copy button is a bare icon like the share one beside it: no frame, no fill, same size and colour.
  const copy = [...row.querySelectorAll('button')].find((button) => button !== share)!
  const frame = getComputedStyle(copy)
  expect([frame.borderTopWidth, frame.backgroundColor]).toEqual(['0px', 'rgba(0, 0, 0, 0)'])
  const look = (button: Element) => {
    const icon = button.querySelector('svg')!
    return [icon.getBoundingClientRect().width, icon.getBoundingClientRect().height, getComputedStyle(icon).color]
  }
  expect(look(copy)).toEqual(look(share))
  await act(async () => number.click())
  expect(write).toHaveBeenCalledWith('115377')
  expect(shared()).toBeNull()
  // The share button's enlarged press area stops short of the number.
  const at = number.getBoundingClientRect()
  expect(share.contains(document.elementFromPoint(at.right - 1, at.top + at.height / 2))).toBe(false)
  await act(async () => share.click())
  await expect.poll(shared).not.toBeNull()
  expect(write).toHaveBeenCalledTimes(1)
  write.mockRestore()
})

it('a long agent name wraps to two lines instead of being cut', async () => {
  await page.viewport(1100, 800)
  await card(agent)
  const name = harness.container.querySelector<HTMLElement>('.gg-pop-pn')!
  expect(name.scrollWidth, 'no horizontal cut').toBeLessThanOrEqual(name.clientWidth)
  expect(name.scrollHeight, 'no line clipped').toBeLessThanOrEqual(name.clientHeight)
})
