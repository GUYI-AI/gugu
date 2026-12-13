import { expect, it } from 'vitest'
import { pathSegments } from '../../../apps/desktop/src/lib/remoteFolderPath'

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
