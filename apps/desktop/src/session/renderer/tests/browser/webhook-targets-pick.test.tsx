import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { WebhookTargetSheet } from '@/components/chat/WebhookTargets'
import { GROUP_WEBHOOK_TARGET_MAX } from '@/lib/groups/groupWebhooks'
import { createNode, createReactHarness, displayIdentity, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { i18n } from '@/i18n'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'

let h: ReturnType<typeof createReactHarness>
beforeEach(() => { h = createReactHarness() })
afterEach(() => { h.cleanup(); vi.restoreAllMocks() })

it("a webhook's targets are picked on the shared pick sheet: searched, stopped at the limit, saved as picked", async () => {
  await page.viewport(1100, 800)
  await i18n.changeLanguage('zh-CN')
  const members = Array.from({ length: GROUP_WEBHOOK_TARGET_MAX + 2 }, (_, i) => ({ id: `m${i}`, type: i === 0 ? 'agent' as const : 'human' as const }))
  const identitiesById = Object.fromEntries(members.map((member, i) => [member.id, displayIdentity(member.id, { display_name: i === 0 ? '值班助手' : `成员${i}` })]))
  const onSave = vi.fn()
  await renderWithAppProviders(h, createNode(WebhookTargetSheet, { members, initial: ['m1'], actionLabel: '保存', onSave, onClose: vi.fn() }), { chat: { identitiesById } })
  const sheet = document.querySelector<HTMLElement>('[data-testid="group-webhook-targets-picker"]')!
  const rows = () => [...sheet.querySelectorAll<HTMLElement>('[data-pick-row]')]
  expect(rows()).toHaveLength(members.length)
  expect(sheet.querySelector('[data-pick-row="m1"]')!.getAttribute('aria-selected')).toBe('true')

  await userEvent.fill(sheet.querySelector('input')!, '值班')
  expect(rows().map((row) => row.dataset.pickRow)).toEqual(['m0'])
  await userEvent.fill(sheet.querySelector('input')!, 'zhiban')
  expect(rows().map((row) => row.dataset.pickRow)).toEqual(['m0'])
  rows()[0]!.click()
  await userEvent.fill(sheet.querySelector('input')!, '')

  // Pick until the limit; one more tap adds no one, and the foot says why.
  for (const row of rows()) if (row.getAttribute('aria-selected') !== 'true') row.click()
  await expect.poll(() => rows().filter((row) => row.getAttribute('aria-selected') === 'true').length).toBe(GROUP_WEBHOOK_TARGET_MAX)
  expect(sheet.textContent).toContain(i18n.t('group.webhooks.targetsLimit', { ns: 'messaging', max: GROUP_WEBHOOK_TARGET_MAX }))

  sheet.querySelector<HTMLButtonElement>('[data-testid="group-webhook-targets-picker-action"]')!.click()
  expect(onSave).toHaveBeenCalledOnce()
  const saved = onSave.mock.calls[0]![0] as string[]
  expect(saved).toHaveLength(GROUP_WEBHOOK_TARGET_MAX)
  expect(saved.slice(0, 2)).toEqual(['m1', 'm0'])
})
