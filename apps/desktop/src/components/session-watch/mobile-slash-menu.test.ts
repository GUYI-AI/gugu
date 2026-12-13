import { expect, it, vi } from 'vitest'
import { phoneMenuBar } from '../../mobile/composer/phone-menu-bar'
import { commandReading, readMobileSlashCommands } from './mobile-slash-menu'

it('records a fixed event and never forwards raw host diagnostics', async () => {
  const warn = vi.fn()
  const read = vi.fn().mockRejectedValue(new Error('synthetic private diagnostic'))
  await expect(readMobileSlashCommands(read, warn)).rejects.toThrow('Could not read the command list')
  expect(warn).toHaveBeenCalledExactlyOnceWith()
})

it('falls back after a failed or absent report, not after an explicit empty or while reading', () => {
  const oldOrMissing = { state: 'value', value: {}, error: null } as const
  const empty = { state: 'value' as const, value: { advertised: [] }, error: null }
  expect(commandReading({ state: 'unknown' }, false)).toEqual({ advertised: undefined, fallback: false })
  expect(commandReading(oldOrMissing, false)).toEqual({ advertised: undefined, fallback: true })
  expect(commandReading(empty, false)).toEqual({ advertised: [], fallback: false })
  expect(commandReading(empty, true)).toEqual({ advertised: undefined, fallback: false })
  expect(commandReading({ ...empty, error: new Error('refresh failed') }, false)).toEqual({ advertised: undefined, fallback: true })
  expect(commandReading({ state: 'error', error: new Error('first read failed') }, false)).toEqual({ advertised: undefined, fallback: true })
})

it('keeps remote skills in slash, not in the session or creation toolbar', () => {
  const available = { work: true, skills: true, topics: true, agents: true, folder: true }
  expect(phoneMenuBar('agent', available)).toEqual(['topics', 'agents', 'work'])
  expect(phoneMenuBar('roomAgent', available)).toEqual(['topics', 'agents', 'work'])
  expect(phoneMenuBar('create', available)).toEqual(['folder', 'work'])
})
