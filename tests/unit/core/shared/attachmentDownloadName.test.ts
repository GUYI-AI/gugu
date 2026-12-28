import { afterEach, expect, it } from 'vitest'
import { attachmentDownloadName, nameRoom } from '@gugu/core/shared/attachmentDownloadName.mjs'

// Windows allows a whole path 259 UTF-16 units, ext4 a name 255 bytes.
it('keeps a disk name within 100 UTF-16 units and 200 bytes, with its extension', () => {
  expect(attachmentDownloadName(`${'a'.repeat(150)}.xlsx`)).toBe(`${'a'.repeat(95)}.xlsx`)
  expect(attachmentDownloadName('b'.repeat(150))).toBe('b'.repeat(100))
  // Three bytes a character: the bytes run out first.
  expect(attachmentDownloadName(`${'报'.repeat(150)}.pdf`)).toBe(`${'报'.repeat(65)}.pdf`)
  // Two units a character: never half of one.
  expect(attachmentDownloadName(`a${'😀'.repeat(80)}`)).toBe(`a${'😀'.repeat(49)}`)
  expect(attachmentDownloadName(`${'c'.repeat(150)}.${'d'.repeat(80)}`)).toBe(`${'c'.repeat(40)}.${'d'.repeat(59)}`)
  expect(attachmentDownloadName('年度 报告.pdf')).toBe('年度 报告.pdf')
})

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
afterEach(() => Object.defineProperty(process, 'platform', platform))

it('leaves a name what its folder leaves of the 259 units of a Windows path', () => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const folder = 'C:\\'.padEnd(200, 'f')
  expect(nameRoom(folder)).toBe(58)
  const name = attachmentDownloadName(`${'a'.repeat(150)}.xlsx`, nameRoom(folder))
  expect(name).toBe(`${'a'.repeat(53)}.xlsx`)
  expect(`${folder}\\${name}`).toHaveLength(259)
  expect(nameRoom('C:\\short')).toBe(100)
  // A folder already past it: the name stays readable.
  expect(attachmentDownloadName(`${'a'.repeat(30)}.xlsx`, nameRoom(folder.padEnd(300, 'f')))).toBe(`${'a'.repeat(8)}.xlsx`)

  Object.defineProperty(process, 'platform', { value: 'linux' })
  expect(nameRoom(folder)).toBe(100)
})
