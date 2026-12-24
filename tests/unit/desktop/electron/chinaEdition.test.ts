import { describe, expect, test, vi } from 'vitest'
import { oneLineInstallCommand } from '../../../../apps/desktop/electron/server/ssh-install/logic'
import { builtServerDownloadBase, OFFICIAL_SERVER_DOWNLOAD_BASE, serverDownloadBase, serverInstallTarget } from '../../../../apps/desktop/electron/server/server-download'
import { STABLE_UPDATE_FEED_URL, updateFeedOptions } from '../../../../apps/desktop/electron/updateFeeds'
import { parseGuguLink } from '../../../../packages/core/src/shared/ui/guguLink'

vi.mock('@gugu/core/shared/region', () => ({ CN_BUILD: true }))
vi.mock('@gugu/core/cloud/config', async (original) => ({ ...await original<object>(), getSupabaseUrl: () => 'https://db.example.cn' }))

describe('China edition at run time', () => {
  test('an unfilled feed means no updates, never the other edition\'s download site', () => {
    expect(updateFeedOptions('stable', 'linux')).toBeNull()
    expect(updateFeedOptions('beta', 'linux')).toBeNull()
    expect(STABLE_UPDATE_FEED_URL).toBe('')
  })

  test('with no server download site there is nowhere to download from, never the other edition\'s', () => {
    expect(builtServerDownloadBase()).not.toBe(OFFICIAL_SERVER_DOWNLOAD_BASE)
    expect(new URL(serverDownloadBase({})).hostname.endsWith('.invalid')).toBe(true)
    expect(serverInstallTarget()).toEqual({ backend: 'https://db.example.cn', downloadBase: null })
  })

  test('App tab links in the region\'s scheme are read back', () => {
    expect(parseGuguLink('gugu-cn://app/board/main')).toEqual(parseGuguLink('gugu://app/board/main'))
    expect(parseGuguLink('gugu-cn://app/board/main')).toMatchObject({ kind: 'app', extensionId: 'board', tab: 'main' })
  })

  test('the server install command names the region, so install.sh takes the region\'s own names', () => {
    expect(oneLineInstallCommand('https://download.example.cn/releases/server', 'https://db.example.cn', 'stable'))
      .toContain('GUGU_SERVER_REGION=cn sh')
  })
})
