export function serverHome(): string {
  const home = process.env.GUGU_SERVER_HOME
  if (!home) throw new Error('GUGU_SERVER_HOME 未设置(应由 server 入口设置)')
  return home
}
