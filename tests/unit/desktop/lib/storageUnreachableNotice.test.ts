import { afterEach, beforeEach, expect, it, vi } from 'vitest'

/**
 * iOS 26.0–26.4: after WebKit's storage process went, every open of the page's databases fails with the loss error until
 * the page reloads. The person is told once, with one button; the page is not reloaded under them.
 */
const notify = vi.fn()
const dismissNotice = vi.fn()
vi.mock('../../../../apps/desktop/src/lib/notices', () => ({ notify, dismissNotice }))

const lost = () => new DOMException('Connection to Indexed Database server lost. Refresh the page to try again', 'UnknownError')
let handles: typeof import('../../../../apps/desktop/src/lib/platform/indexedDbHandle')
let install: typeof import('../../../../apps/desktop/src/lib/storageUnreachableNotice')
let i18n: typeof import('../../../../apps/desktop/src/i18n')['i18n']
beforeEach(async () => {
  vi.resetModules()
  notify.mockClear()
  dismissNotice.mockClear()
  handles = await import('../../../../apps/desktop/src/lib/platform/indexedDbHandle')
  install = await import('../../../../apps/desktop/src/lib/storageUnreachableNotice')
  await import('../../../../apps/desktop/src/i18n/registerMainCatalog')
  ;({ i18n } = await import('../../../../apps/desktop/src/i18n'))
})
let stop = () => {}
afterEach(() => stop())

const failing = (error: () => Error) => handles.createIndexedDbHandle(() => Promise.reject(error()))

it('two opens failing with the loss error in a row show one notice whose button reloads, and nothing reloads by itself', async () => {
  const reload = vi.fn()
  stop = install.installStorageUnreachableNotice(reload)
  await expect(failing(lost).get()).rejects.toThrow('server lost')
  expect(notify).not.toHaveBeenCalled()
  await expect(failing(lost).get()).rejects.toThrow('server lost')
  await expect(failing(lost).get()).rejects.toThrow('server lost')
  expect(notify).toHaveBeenCalledTimes(1)
  expect(reload).not.toHaveBeenCalled()
  const notice = notify.mock.calls[0][0]
  expect(notice).toMatchObject({ key: install.STORAGE_UNREACHABLE_NOTICE, ongoing: true, tier: 'error' })
  await i18n.changeLanguage('zh-CN')
  expect(notice.title()).toBe('本机存储断开了：请先复制保存还没发出的内容，再重新加载；升级到 iOS 26.5 或以上可避免。')
  expect(notice.action.label()).toBe('重新加载')
  notice.action.onClick()
  expect(reload).toHaveBeenCalledTimes(1)
})

it('an open that succeeds between two failures, or other open failures, are not that state', async () => {
  stop = install.installStorageUnreachableNotice(vi.fn())
  const db = Object.assign(new EventTarget(), { close: vi.fn(), transaction: vi.fn() }) as unknown as IDBDatabase
  await expect(failing(lost).get()).rejects.toThrow('server lost')
  await handles.createIndexedDbHandle(async () => db).get()
  await expect(failing(lost).get()).rejects.toThrow('server lost')
  await expect(failing(() => new DOMException('Disk I/O error', 'UnknownError')).get()).rejects.toThrow('Disk')
  await expect(failing(() => new Error('indexedDB upgrade blocked')).get()).rejects.toThrow('blocked')
  expect(notify).not.toHaveBeenCalled()
})

const fakeDb = () => Object.assign(new EventTarget(), { close: vi.fn(), transaction: vi.fn() }) as unknown as IDBDatabase

it('opens are counted in the order they finish: lost, opened, lost in one turn shows nothing', async () => {
  stop = install.installStorageUnreachableNotice(vi.fn())
  await Promise.allSettled([failing(lost).get(), handles.createIndexedDbHandle(async () => fakeDb()).get(), failing(lost).get()])
  expect(notify).not.toHaveBeenCalled()
})

it('an open that succeeds after the card came takes the card back', async () => {
  stop = install.installStorageUnreachableNotice(vi.fn())
  await Promise.allSettled([failing(lost).get(), failing(lost).get()])
  expect(notify).toHaveBeenCalledTimes(1)
  await handles.createIndexedDbHandle(async () => fakeDb()).get()
  expect(dismissNotice).toHaveBeenCalledExactlyOnceWith(install.STORAGE_UNREACHABLE_NOTICE)
})
