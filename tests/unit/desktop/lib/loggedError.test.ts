import { expect, it } from 'vitest'
import { loggedError } from '../../../../apps/desktop/src/lib/platform/log'

it('keeps an Error as its own text and a PostgREST error by its fields, never [object Object]', () => {
  expect(loggedError(new TypeError('boom'))).toBe('TypeError: boom')
  expect(loggedError({ message: 'column experts.avatar does not exist', code: '42703', details: null, hint: '' }))
    .toEqual({ message: 'column experts.avatar does not exist', code: '42703' })
  expect(loggedError({ message: 'x', code: 'PGRST116', details: 'The result contains 0 rows', hint: null }))
    .toEqual({ message: 'x', code: 'PGRST116', details: 'The result contains 0 rows' })
  expect(loggedError('offline')).toBe('offline')
  expect(loggedError({ status: 503 })).toBe('[object Object]')
})
