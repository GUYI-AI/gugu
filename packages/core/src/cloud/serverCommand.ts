import { tierSuffix } from '../shared/ui/linkScheme.mjs'

/** vite define 换成字面量:这次构建连的库定下的通道(vite.config.mts serverChannelForDb)。单测里没有,按正式版。 */
declare const __GUGU_SERVER_CHANNEL__: 'stable' | 'beta' | undefined

/**
 * 这个构建连的是哪条通道的库:`stable` 即正式库。经 SSH 装、找、连哪条通道的 server(electron/server/server-names.ts)和
 * 给 App 的 agent 头像地址(session app-programs.ts,只在正式库给)都按它。
 */
export function desktopServerChannel(): 'stable' | 'beta' {
  return typeof __GUGU_SERVER_CHANNEL__ === 'string' ? __GUGU_SERVER_CHANNEL__ : 'stable'
}

/**
 * The command in `~/.local/bin`: `gugu-server`, or `gugu-server-beta` for the Beta channel. Any text that tells a person
 * what to run takes the name from here; written out, it names a command a Beta machine does not have.
 */
export function serverCommand(channel: string = desktopServerChannel()): string {
  return `gugu-server${tierSuffix(channel)}`
}
