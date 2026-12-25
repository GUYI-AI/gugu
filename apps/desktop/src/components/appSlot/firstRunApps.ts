import { CN_BUILD } from '@gugu/core/shared/region'
import { rendererLogger } from '../../lib/log'
import { platform } from '../../platform'
import { fetchInstalledApps, PHONE_HOST } from '../../session/renderer/features/apps/installed-apps'
import { firstRunRunner, type FirstRunDeps } from '../../session/shared/extensions/first-run'
import type { ExtensionManifest } from '../../session/shared/extensions/manifest'
import { appsHere } from './appsHere'
import { phoneApps } from './phoneApps'
import { phoneMarketCatalog } from '../settings/phoneMarketPage'

const log = rendererLogger('app-slot/first-run')

/**
 * 首启默认组在这一页里(规矩在 @shared/extensions/first-run.ts):一启动就开始(main.tsx),❌ 等登录,❌ 出任何页面。
 * - Desktop: installed in main (first-run-apps.ts); this page does nothing.
 * - 手机:手机没有 main,装在这一页里,经它自己的 App store(phoneApps.ts),同一个 runner、同一套规矩。
 */

/** Unwraps an answer of the phone's store, saying what failed. */
async function answered<T>(call: Promise<{ success: boolean; data?: T; error?: string }>): Promise<T> {
  const result = await call
  if (!result.success) throw new Error(result.error || 'no answer')
  return result.data as T
}

/** The phone's way of doing each step: its App store, its market reader. */
function phoneDeps(): FirstRunDeps {
  const here = appsHere!
  return {
    record: () => answered(phoneApps.firstRun.get()),
    save: async (record) => void (await answered(phoneApps.firstRun.set(record))),
    offers: async () =>
      (await phoneMarketCatalog.fetch('phone')).entries
        .filter((entry) => entry.compat === null && !entry.deprecated)
        .map((entry) => ({ manifest: entry.manifest, version: entry.version, firstRun: entry.firstRun })),
    // The phone's index points at an App only once its files are whole (phoneApps.ts `store`).
    here: async () => {
      await phoneApps.ready()
      return (await fetchInstalledApps(PHONE_HOST)).manifests.map((manifest) => manifest.id)
    },
    // An App that asks only for what this phone cannot give does nothing here (agents' tools): not put in.
    usable: (manifest: ExtensionManifest) => {
      const asks = manifest.permissions?.capabilities ?? []
      return here.runs(manifest) && (asks.length === 0 || (here.grantable(manifest).permissions?.capabilities ?? []).length > 0)
    },
    withheld: (id) => phoneApps.withheld(id) !== null,
    install: async (id, version) => {
      const done = await answered(phoneApps.installFromMarket({ ref: { extensionId: id, version }, consent: { kind: 'gugu' } }))
      if (!done.installed) throw new Error(`${id}@${version} did not go in (${done.outcome})`)
      log.info({ id, version }, 'first-run: in')
    },
    arriving: () => {},
    now: () => new Date().toISOString(),
    warn: (message, detail) => log.warn(detail, `first-run: ${message}`),
  }
}

let phoneRunner: ReturnType<typeof firstRunRunner> | null = null
let started = false

/** Once a page load, at its very start: the phone runs the set itself. */
export function startFirstRunApps(): void {
  if (CN_BUILD) return
  if (started) return
  started = true
  if (platform.kind === 'capacitor' && appsHere) {
    phoneRunner = firstRunRunner(phoneDeps())
    void phoneRunner.run()
  }
}
