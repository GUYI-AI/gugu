declare const __APP_VERSION__: string | undefined

/** Settings/About shows the shared desktop release identity. TestFlight's marketing version has a separate lifecycle. */
export function readIOSAppVersion(): string {
  if (typeof __APP_VERSION__ !== 'string' || !__APP_VERSION__) throw new Error('This iOS build carries no app version')
  return __APP_VERSION__
}
