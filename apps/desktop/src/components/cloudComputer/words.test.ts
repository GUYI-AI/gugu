import { describe, expect, it } from 'vitest'
import { CloudComputerError } from '@gugu/core/cloud/cloudComputer'
import { i18n } from '@/i18n/runtime'
import '@/i18n/registerCloudComputersCatalog'
import { cloudComputerErrorText } from './words'

const refusal = (code: string) => new CloudComputerError(409, code, '服务端原话')
const codes = ['busy', 'unavailable', 'not_open', 'not_found', 'already_exists', 'account_unsupported', 'account_banned', 'plan_required',
  'credits_exhausted', 'expired', 'refund_due', 'refund_pending', 'membership_expired', 'unauthorized', 'network', 'target_changed', 'delete_unconfirmed']

describe('cloudComputerErrorText', () => {
  it('words every known refusal from its code, in each language', () => {
    for (const lng of ['en-US', 'zh-CN'] as const) {
      const t = i18n.getFixedT(lng, 'cloudComputers')
      const other = cloudComputerErrorText(t, refusal('some_new_code'))
      expect(other).toBe(t('errors.other'))
      for (const code of codes) {
        const text = cloudComputerErrorText(t, refusal(code))
        expect(text, code).not.toBe(other)
        expect(text, code).not.toContain('服务端原话')
        if (lng === 'en-US') expect(text, code).not.toMatch(/\p{Script=Han}/u)
      }
    }
  })
})
