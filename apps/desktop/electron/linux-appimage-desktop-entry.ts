import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** Marks the entry this app wrote, so one somebody else put under the same name is never replaced. */
const OWN_ENTRY = 'X-Gugu-AppImage=true'
/** Characters that make the Desktop Entry spec require a quoted `Exec` argument. */
const NEEDS_QUOTES = /[\s"'\\<>~|&;$*?#()`]/

/** A value of a desktop entry's string key: its own escape character is the backslash. */
const stringValue = (value: string) => value.replaceAll('\\', '\\\\')

/** One `Exec` argument. ❌ Quoting every path: xdg-open without a known desktop reads a quoted program name literally. */
function execArgument(value: string): string {
  const literal = value.replaceAll('%', '%%')
  return NEEDS_QUOTES.test(value) ? stringValue(`"${literal.replace(/["`$\\]/g, '\\$&')}"`) : literal
}

/**
 * @@@appimage-desktop-entry - An AppImage installs no desktop entry, and `xdg-settings` (what Electron's
 * setAsDefaultProtocolClient runs) refuses to name a handler that has none: every gugu:// link opened nothing.
 * So the running AppImage writes its own, from the entry electron-builder packed into it. On every start, because
 * an update or the person moving the file changes the path it has to start. Hidden from the app menu: it is there
 * to take links and to name the window, not to install the app.
 */
export function writeAppImageDesktopEntry({ env, execPath, argv }: {
  env: NodeJS.ProcessEnv
  execPath: string
  argv: readonly string[]
}): void {
  const { APPIMAGE: appImage, APPDIR: appDir, CHROME_DESKTOP: desktopName } = env
  // A program started from inside some other AppImage (an editor's terminal) inherits that one's variables.
  if (!appImage || !appDir || !execPath.startsWith(`${appDir}${path.sep}`)) return
  // Electron sets it from package.json `desktopName`: the very name it hands xdg-settings.
  if (!desktopName) throw new Error('CHROME_DESKTOP is not set')

  const dataHome = env.XDG_DATA_HOME && path.isAbsolute(env.XDG_DATA_HOME)
    ? env.XDG_DATA_HOME
    : path.join(env.HOME || os.homedir(), '.local', 'share')
  const entryPath = path.join(dataHome, 'applications', desktopName)
  if (fs.existsSync(entryPath) && !fs.readFileSync(entryPath, 'utf8').split('\n').includes(OWN_ENTRY)) return

  const name = path.basename(desktopName, '.desktop')
  const iconPath = path.join(dataHome, 'icons', 'hicolor', '512x512', 'apps', `${name}.png`)
  const packed = fs.readFileSync(path.join(appDir, desktopName), 'utf8').split('\n')
    .filter((line) => line && !/^(Exec|TryExec|Icon|NoDisplay|X-AppImage-Version)=/.test(line))
  // The flags this start needed to run (AppRun adds --no-sandbox where the sandbox cannot start).
  const flags = argv.includes('--no-sandbox') ? ['--no-sandbox'] : []
  const entry = [
    ...packed,
    `Exec=${[execArgument(appImage), ...flags, '%U'].join(' ')}`,
    `TryExec=${stringValue(appImage)}`,
    `Icon=${stringValue(iconPath)}`,
    'NoDisplay=true',
    OWN_ENTRY,
  ]

  fs.mkdirSync(path.dirname(iconPath), { recursive: true })
  fs.copyFileSync(path.join(appDir, `${name}.png`), iconPath)
  fs.mkdirSync(path.dirname(entryPath), { recursive: true })
  fs.writeFileSync(entryPath, `${entry.join('\n')}\n`)
}
