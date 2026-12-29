import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { writeAppImageDesktopEntry } from '../../../../apps/desktop/electron/linux-appimage-desktop-entry'

// What electron-builder packs into the AppImage.
const PACKED = `[Desktop Entry]
Name=咕咕
Exec=AppRun --no-sandbox %U
Terminal=false
Type=Application
Icon=gugu
StartupWMClass=gugu
X-AppImage-Version=0.3.33
MimeType=x-scheme-handler/gugu;
`

let root: string
let appDir: string

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'gugu-appimage-'))
  appDir = path.join(root, 'mount')
  fs.mkdirSync(appDir)
  fs.writeFileSync(path.join(appDir, 'gugu.desktop'), PACKED)
  fs.writeFileSync(path.join(appDir, 'gugu.png'), 'icon')
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

const entryPath = () => path.join(root, 'home/.local/share/applications/gugu.desktop')
const iconPath = () => path.join(root, 'home/.local/share/icons/hicolor/512x512/apps/gugu.png')

function write({ appImage = '/opt/gugu-0.3.33-x86_64.AppImage', argv = ['gugu'], execPath = '', env = {} } = {}) {
  writeAppImageDesktopEntry({
    env: { HOME: path.join(root, 'home'), APPIMAGE: appImage, APPDIR: appDir, CHROME_DESKTOP: 'gugu.desktop', ...env },
    execPath: execPath || path.join(appDir, 'gugu'),
    argv,
  })
}
const line = (key: string) => fs.readFileSync(entryPath(), 'utf8').split('\n').find((text) => text.startsWith(`${key}=`))

describe('AppImage desktop entry', () => {
  it('writes a hidden handler that starts the AppImage, from the packed entry', () => {
    write()
    expect(fs.readFileSync(entryPath(), 'utf8')).toBe(`[Desktop Entry]
Name=咕咕
Terminal=false
Type=Application
StartupWMClass=gugu
MimeType=x-scheme-handler/gugu;
Exec=/opt/gugu-0.3.33-x86_64.AppImage %U
TryExec=/opt/gugu-0.3.33-x86_64.AppImage
Icon=${iconPath()}
NoDisplay=true
X-Gugu-AppImage=true
`)
    expect(fs.readFileSync(iconPath(), 'utf8')).toBe('icon')
  })

  it('follows the file when an update or a move changes its path', () => {
    write()
    write({ appImage: '/opt/gugu-0.3.34-x86_64.AppImage' })
    expect(line('Exec')).toBe('Exec=/opt/gugu-0.3.34-x86_64.AppImage %U')
    expect(line('TryExec')).toBe('TryExec=/opt/gugu-0.3.34-x86_64.AppImage')
  })

  it('quotes and escapes a path as the Desktop Entry spec asks', () => {
    write({ appImage: '/home/a b/下载/gugu (1) 100% $x.AppImage', argv: ['gugu', '--no-sandbox'] })
    expect(line('Exec')).toBe('Exec="/home/a b/下载/gugu (1) 100%% \\\\$x.AppImage" --no-sandbox %U')
    expect(line('TryExec')).toBe('TryExec=/home/a b/下载/gugu (1) 100% $x.AppImage')
  })

  it('keeps to XDG_DATA_HOME', () => {
    write({ env: { XDG_DATA_HOME: path.join(root, 'data') } })
    expect(fs.existsSync(path.join(root, 'data/applications/gugu.desktop'))).toBe(true)
    expect(fs.existsSync(entryPath())).toBe(false)
  })

  it('leaves an entry somebody else put there', () => {
    fs.mkdirSync(path.dirname(entryPath()), { recursive: true })
    fs.writeFileSync(entryPath(), '[Desktop Entry]\nExec=/usr/bin/mine %U\n')
    write()
    expect(line('Exec')).toBe('Exec=/usr/bin/mine %U')
  })

  it('writes nothing outside its own AppImage', () => {
    write({ appImage: '' })
    // Started from inside another AppImage: the variables are that one's.
    write({ execPath: '/usr/lib/gugu/gugu' })
    expect(fs.existsSync(path.join(root, 'home'))).toBe(false)
  })
})
