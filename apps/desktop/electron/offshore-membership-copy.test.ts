import { expect, it, vi } from 'vitest'

vi.mock('@gugu/core/shared/region', () => ({ CN_BUILD: true }))

// The China build has nowhere to buy or renew a membership, so none of these may send a person to one.
it('asks nobody to join, renew or upgrade', async () => {
  const texts: string[] = [(await import('@gugu/core/cloud/machineLimit')).MACHINE_LIMIT_NEXT_STEP]
  for (const lang of ['zh-CN', 'en-US']) {
    const common = (await import(`../src/i18n/locales/${lang}/common.ts`)).default
    const settings = (await import(`../src/i18n/locales/${lang}/settings.ts`)).default
    texts.push(common.cloudComputer.reason.plan_required, common.cloudComputer.reason.membership_expired, settings.model.membersOnly)
  }
  const { hostCatalog } = await import('../shared/host-localization')
  for (const locale of ['zh-CN', 'en-US'] as const) {
    texts.push(hostCatalog(locale).hostErrors.membershipRequired, hostCatalog(locale).sessionPlatform.credentialUnavailable.membership)
  }
  const { enUSCapabilityMessages, zhCNCapabilityMessages } = await import('../src/session/renderer/localization/messages-capabilities')
  for (const catalog of [enUSCapabilityMessages, zhCNCapabilityMessages]) {
    texts.push(catalog['guguCatalog.reason.membership-required'], catalog['guguCatalog.namedReason.membership-required'], catalog['sessionDefaults.titleModelMembership'])
  }
  for (const lang of ['zh-CN', 'en-US']) texts.push((await import(`../src/i18n/locales/${lang}/connections.ts`)).default.connectors.authorizationMembershipExpired)
  for (const text of texts) expect(text).not.toMatch(/会员|续费|套餐|membership|renew|upgrade|Plus/i)
  expect(texts.length).toBeGreaterThan(6)
})
