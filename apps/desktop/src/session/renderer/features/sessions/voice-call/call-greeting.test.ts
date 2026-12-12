import { afterEach, expect, it, vi } from 'vitest'
import { pickCallGreeting } from './call-greeting'

const translate = (key: string, values?: Readonly<Record<string, string | number>>) =>
  values?.name ? `${key} ${values.name}` : key

afterEach(() => vi.restoreAllMocks())

it('occasionally includes the caller’s display name and avoids adjacent repeats', () => {
  vi.spyOn(Math, 'random').mockReturnValueOnce(0.99).mockReturnValueOnce(0.99).mockReturnValueOnce(0)
  const first = pickCallGreeting(translate, ' 林 一 ')
  const second = pickCallGreeting(translate, ' 林 一 ')
  expect(first).toMatch(/\.[789] 林 一$/u)
  expect(second).toMatch(/\.[789] 林 一$/u)
  expect(second).not.toBe(first)
  expect(pickCallGreeting(translate, '林一')).toBe('voice.call.greeting.0')
})

it('only picks unnamed greetings when there is no usable display name', () => {
  vi.spyOn(Math, 'random').mockReturnValue(0.99)
  expect(pickCallGreeting(translate, null)).toMatch(/\.[0-6]$/u)
  expect(pickCallGreeting(translate, '   ')).toMatch(/\.[0-6]$/u)
})
