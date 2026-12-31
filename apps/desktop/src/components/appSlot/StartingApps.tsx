import { useEffect } from 'react'
import type { edition } from '@gugu/edition/renderer'
import { rendererLogger } from '../../lib/log'
import { platform } from '../../platform'

const log = rendererLogger('app-slot/starting-apps')

/** Puts in what is missing, as far as nobody has to be asked, and stands the Apps first on the rail. */
async function start(apps: readonly string[]) {
  const [{ rpc }, { installedApps, LOCAL_HOST }, { pinFirst }] = await Promise.all([
    import('../../session/renderer/lib/ipc'), import('../../session/renderer/features/apps/installed-apps'), import('../../session/renderer/features/apps/app-dock')])
  // gugu's own first set first: what goes in after us would stand on the rail before anyone looked at it.
  await rpc.extensions.retryFirstRun()
  const here = async () => new Set((await installedApps.reread(LOCAL_HOST)).extensions.map((manifest) => manifest.id))
  const had = await here()
  for (const id of apps) {
    if (had.has(id)) continue
    const install = (consent: { kind: 'return' } | { kind: 'given'; digest: string }) => rpc.extensions.installFromMarket({ ref: { extensionId: id }, consent })
    let answer = await install({ kind: 'return' })
    // One that asks for a permission is left to the person, who finds it in the market.
    if (answer.success && answer.data?.outcome === 'ask' && !answer.data.asks) answer = await install({ kind: 'given', digest: answer.data.ask.manifestDigest })
    if (!answer.success) log.warn({ id, error: answer.error }, 'a starting App did not go in')
  }
  const now = await here()
  await pinFirst(apps.filter((id) => now.has(id)))
}

/** Once on a computer for an account its organization gives them to; from then on the rail is the person's. */
export function StartingApps({ useApps }: { useApps: NonNullable<typeof edition.shell.useStartingApps> }) {
  const given = useApps(), apps = given && given.apps.join(' '), done = given?.done
  useEffect(() => {
    if (platform.kind !== 'electron' || !apps || !done) return
    let left = false
    void start(apps.split(' ')).then(() => { if (!left) done() }, (error: unknown) => {
      // Asked again the next time the app opens.
      log.warn({ error: error instanceof Error ? error.message : String(error) }, 'the starting Apps were not set')
    })
    return () => { left = true }
  }, [apps, done])
  return null
}
