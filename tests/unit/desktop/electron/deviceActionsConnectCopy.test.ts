// The reason Settings → Device control shows under a failed Connect is in the computer's language.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { FamilyDeps } from '../../../../apps/desktop/electron/device-actions/catalog'
import { createAllFamilies } from '../../../../apps/desktop/electron/device-actions/families'
import { createDeviceActionsRuntime } from '../../../../apps/desktop/electron/device-actions/runtime'
import { createDeviceActionGrantsStore } from '../../../../apps/desktop/electron/device-actions/grants-store'
import { createDeviceActionsProvider } from '../../../../apps/desktop/electron/device-actions/provider'
import { HostLocaleStore, installHostLocaleStore } from '../../../../apps/desktop/electron/host-locale-store'

let home: string
beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'gugu-connect-copy-')) })
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(home, { recursive: true, force: true }) })

const notify = vi.fn(async (_title: string, _body: string) => ({ shown: true }))

function provider(permission: string) {
  const deps: FamilyDeps = {
    platform: 'darwin', nativeDir: '/x', now: () => new Date(), homedir: () => home,
    clipboardRead: () => '', clipboardWrite: () => undefined, notify,
    openExternal: async () => undefined, trashItem: async () => undefined,
    jxa: (async () => ({})) as never,
    exec: async () => ({ stdout: '', stderr: 'boom', code: 1 }),
    macHelper: () => ({ available: () => ({ ok: true as const }), call: (async () => ({ status: permission })) as never, dispose: () => undefined }),
  }
  return createDeviceActionsProvider({ store: createDeviceActionGrantsStore(path.join(home, 'grants.json')), families: createAllFamilies(), deps })
}

async function reasons(permission: string): Promise<string[]> {
  const p = provider(permission)
  const denied = vi.spyOn(fs.promises, 'readdir').mockRejectedValue(Object.assign(new Error('EPERM'), { code: 'EPERM' }))
  const groups = ['calendar', 'reminders', 'contacts', 'location', 'files.desktop', 'files.other', 'shortcuts']
  const messages: string[] = []
  for (const group of groups) {
    const result = await p.connect(group)
    if (result.ok) throw new Error(`${group} connected`)
    messages.push(result.message)
  }
  denied.mockRestore()
  const missing = await p.connect('files.downloads')
  if (!missing.ok) messages.push(missing.message)
  await p.connect('notification')
  messages.push(...notify.mock.lastCall!.slice(0, 2))
  return messages
}

describe('why a device-control group did not connect', () => {
  // macOS lists the app as 咕咕 in every language, so that name is the one Chinese word left in the English text.
  it('is English on an English computer', async () => {
    installHostLocaleStore(new HostLocaleStore(() => ['en-US']))
    for (const permission of ['not_determined', 'denied']) {
      for (const message of await reasons(permission)) expect(message.replaceAll('咕咕', '')).not.toMatch(/\p{Script=Han}/u)
    }
  })

  it('keeps its Chinese on a Chinese computer', async () => {
    installHostLocaleStore(new HostLocaleStore(() => ['zh-CN']))
    expect(await reasons('denied')).toEqual([
      'macOS 未允许咕咕使用「日历」：请在 系统设置 → 隐私与安全性 → 日历 中开启咕咕，然后再次点击「连接」',
      'macOS 未允许咕咕使用「提醒事项」：请在 系统设置 → 隐私与安全性 → 提醒事项 中开启咕咕，然后再次点击「连接」',
      'macOS 未允许咕咕使用「通讯录」：请在 系统设置 → 隐私与安全性 → 通讯录 中开启咕咕，然后再次点击「连接」',
      'macOS 没允许咕咕使用定位：去 系统设置 → 隐私与安全性 → 定位服务 里打开咕咕，再点一次「连接」',
      'macOS 没允许咕咕访问「桌面」文件夹：去 系统设置 → 隐私与安全性 → 文件与文件夹 → 咕咕，打开「桌面文件夹」，再点一次「连接」',
      `macOS 没让咕咕读个人文件夹（${home}）：去 系统设置 → 隐私与安全性 → 完全磁盘访问权限 里打开咕咕，再点一次「连接」`,
      '读不到快捷指令：boom',
      `这台电脑上没有「下载」文件夹（${path.join(home, 'Downloads')}）`,
      '咕咕', '这台电脑可以收到助理发来的通知了',
    ])
  })

  it('names a missing component and the opened System Settings page in the computer\'s language', async () => {
    const runtime = (nativeDir: string | null) => createDeviceActionsRuntime({
      userData: home, deviceId: async () => 'd', nativeDir, isPackaged: true, serverMode: false, platform: 'darwin',
      openSystemSettings: async () => undefined, log: { info: () => undefined, warn: () => undefined },
      deps: { clipboardRead: () => '', clipboardWrite: () => undefined, notify, openExternal: async () => undefined, trashItem: async () => undefined },
    })
    installHostLocaleStore(new HostLocaleStore(() => ['en-US']))
    const english = runtime(null)
    expect(await english.connect('calendar')).toMatchObject({ code: 'unsupported', message: 'Gugu on this computer is missing components because the installation is incomplete. Reinstall Gugu.' })
    vi.spyOn(fs.promises, 'readdir').mockRejectedValue(Object.assign(new Error('EPERM'), { code: 'EPERM' }))
    expect(await english.connect('files.desktop')).toMatchObject({ openedSettings: true, message: expect.stringMatching(/click Connect again\. System Settings is open at that page\.$/) })
    installHostLocaleStore(new HostLocaleStore(() => ['zh-CN']))
    expect(await english.connect('calendar')).toMatchObject({ message: '这台电脑上的咕咕缺原生组件（安装包不完整），请重新安装咕咕' })
    expect(await english.connect('files.desktop')).toMatchObject({ message: expect.stringMatching(/再点一次「连接」\(已打开系统设置里对应的那一页\)$/) })
    english.dispose()
  })
})
