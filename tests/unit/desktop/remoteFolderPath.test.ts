import { expect, it } from 'vitest'
import { completionCandidates, filterEntries, pathSegments } from '../../../apps/desktop/src/lib/remoteFolderPath'

it('keeps Windows breadcrumb targets on the listed drive', () => {
  expect(pathSegments('D:\\work\\src')).toEqual([
    { label: 'D:\\', path: 'D:\\' },
    { label: 'work', path: 'D:\\work' },
    { label: 'src', path: 'D:\\work\\src' },
  ])
  expect(pathSegments('D:/work\\src/')).toEqual(pathSegments('D:\\work\\src'))
  expect(pathSegments('D:\\')).toEqual([{ label: 'D:\\', path: 'D:\\' }])
  expect(pathSegments('/a\\b')).toEqual([{ label: '/', path: '/' }, { label: 'a\\b', path: '/a\\b' }])
})

it('matches equivalent accents without rewriting the remote filename or losing exact matches', () => {
  const decomposed = { name: 'Cafe\u0301', kind: 'dir' } as const
  const composed = { name: 'Café', kind: 'dir' } as const
  expect(filterEntries([decomposed], 'AFÉ')).toEqual([decomposed])
  expect(filterEntries([composed], 'afe\u0301')).toEqual([composed])
  expect(completionCandidates([decomposed], 'Café')[0]).toBe(decomposed)
  expect(completionCandidates([decomposed, composed], 'Café')).toEqual([composed, decomposed])
  expect(completionCandidates([decomposed], 'Cafe')).toEqual([decomposed])
})
