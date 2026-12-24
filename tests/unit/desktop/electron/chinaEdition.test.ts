import { describe, expect, test, vi } from 'vitest'
import { oneLineInstallCommand } from '../../../../apps/desktop/electron/server/ssh-install/logic'
import { STABLE_UPDATE_FEED_URL, updateFeedOptions } from '../../../../apps/desktop/electron/updateFeeds'

vi.mock('@gugu/core/shared/region', () => ({ CN_BUILD: true }))

describe('China edition at run time', () => {
  test('an unfilled feed means no updates, never the other edition\'s download site', () => {
    expect(updateFeedOptions('stable', 'linux')).toBeNull()
    expect(updateFeedOptions('beta', 'linux')).toBeNull()
    expect(STABLE_UPDATE_FEED_URL).toBe('')
  })

  test('the server install command names the region, so install.sh takes the region\'s own names', () => {
    expect(oneLineInstallCommand('https://download.example.cn/releases/server', 'https://db.example.cn', 'stable'))
      .toContain('GUGU_SERVER_REGION=cn sh')
  })
})
