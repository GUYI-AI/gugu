import { app, BrowserWindow, dialog, session, webContents } from 'electron'
import { existsSync, readFileSync } from 'fs'
import { dirname, join } from 'path'
import { hostCopy } from './host-locale-store'
import { createLogger } from './lib/logger'
import { createSelectAccountHandler, webAuthnKeychainGroup } from './macWebAuthn'
import { screenOf } from '../shared/device-kind'

// @@@touchid-passkey 内嵌描述文件启用 Touch ID；先选界面语言，系统提示沿用该语言。
export function enableMacTouchIdPasskeys(
  loadEmdashBridge: () => Pick<typeof import('./sessionpage/emdash-main-bridge'), 'emdashVisibleHostOfPage'> | null,
): void {
  // A server has no window or person at it for Touch ID, and its electron stand-in has no configureWebAuthn.
  if (process.platform !== 'darwin' || !app.isPackaged || screenOf() !== 'here') return
  const logger = createLogger('webauthn')
  const profilePath = join(dirname(process.execPath), '..', 'embedded.provisionprofile')
  // 描述文件是 CMS 包着的 plist,按 latin1 读,里面那段 XML 原样可见(只取 ASCII 的应用 ID)。
  const keychainAccessGroup = webAuthnKeychainGroup(existsSync(profilePath) ? readFileSync(profilePath, 'latin1') : null)
  if (!keychainAccessGroup) {
    logger.info('包里没有嵌描述文件(开发版 / 验收包 / ad-hoc 包),不开 Touch ID 通行密钥')
    return
  }
  app.configureWebAuthn({ touchID: { keychainAccessGroup, promptReason: hostCopy().webAuthn.touchIdReason } })
  logger.info({ keychainAccessGroup }, 'Touch ID 通行密钥已开')

  // 多把密钥时必须恰好回调一次。看不见的页面不弹选择。
  // 默认和后建的浏览器档案都要接选账号事件，否则请求会取消。
  const handle = createSelectAccountHandler<BrowserWindow, Electron.WebFrameMain>({
    parentFor: (frame) => {
      const contents = frame ? webContents.fromFrame(frame) : undefined
      if (!contents || contents.isDestroyed()) return null
      // 会话页决定内置网页的可见窗口；旧页面用 webContents 的原生窗口。
      const page = loadEmdashBridge()?.emdashVisibleHostOfPage(contents)
      if (page !== undefined) return page
      const owner = BrowserWindow.fromWebContents(contents)
      return owner && !owner.isDestroyed() && owner.isVisible() && !owner.isMinimized() ? owner : null
    },
    copy: () => hostCopy().webAuthn.chooseAccount,
    ask: async (parent, options) => (await dialog.showMessageBox(parent, { type: 'question', ...options, defaultId: 0 })).response,
    warn: (message, error) => logger.warn({ err: error }, message),
  })
  const onSelectAccount = (
    _event: Electron.Event,
    details: Electron.SelectWebauthnAccountDetails,
    callback: (credentialId?: string | null) => void,
  ): void => handle(details, callback)
  const register = (target: Electron.Session) => target.on('select-webauthn-account', onSelectAccount)
  register(session.defaultSession)
  app.on('session-created', register)
}
