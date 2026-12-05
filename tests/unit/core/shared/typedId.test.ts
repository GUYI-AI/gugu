import { expect, it } from 'vitest'
import { encodeTypedId, readTypedIdLenient, TYPED_ID_KINDS } from '@gugu/core/shared/typedId.mjs'

it('distinguishes a retired project address from an opaque message key in historical text', () => {
  const oldAddress = 'project:83f78a54-dd2e-464e-a3f2-63830653f64c'
  expect(readTypedIdLenient('msg', oldAddress)).toBeNull()
  expect(() => encodeTypedId('msg', oldAddress)).toThrow('double-encode')
  expect(TYPED_ID_KINDS).not.toContain('project')
  const key = 'turn-failure:batch:05ccc1'
  expect(readTypedIdLenient('msg', key)).toBe(key)
  expect(readTypedIdLenient('msg', encodeTypedId('msg', key))).toBe(key)
})
