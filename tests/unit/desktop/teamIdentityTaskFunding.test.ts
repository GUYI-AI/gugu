import { expect, it } from 'vitest'
import { identityFundingTaskId } from '../../../apps/desktop/electron/team-model-funding'
const auth = (generation?: unknown, owner = 'same-human') => ({ userId: owner,
  accessToken: 'x.'+Buffer.from(JSON.stringify({ sub: owner, app_metadata: generation === undefined ? {} : { gugu_identity_generation: generation } })).toString('base64url')+'.x' })
it('keeps ordinary personal/team task IDs unchanged', () => {
  expect(identityFundingTaskId(auth(), 'conversation')).toBe('conversation')
  expect(identityFundingTaskId(auth(0), 'conversation')).toBe('conversation')
})
it('starts a distinct immutable payer task each migration round without changing the conversation ID', () => {
  const id = 'original-conversation'
  expect(identityFundingTaskId(auth(1), id)).toBe(identityFundingTaskId(auth(1), id))
  expect(new Set([0,1,2,3,4,5].map(generation => identityFundingTaskId(auth(generation), id))).size).toBe(6)
  expect(identityFundingTaskId(auth(1), id).length).toBeLessThanOrEqual(128)
  expect(identityFundingTaskId(auth(1,'other-human'), id)).not.toBe(identityFundingTaskId(auth(1), id))
  expect(id).toBe('original-conversation')
})
it('rejects malformed migration claims', () => {
  for (const generation of [-1, '1', 1.5, Number.MAX_SAFE_INTEGER+1]) expect(() => identityFundingTaskId(auth(generation), 'conversation')).toThrow()
})
