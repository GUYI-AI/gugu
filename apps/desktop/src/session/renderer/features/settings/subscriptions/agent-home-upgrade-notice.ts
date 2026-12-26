import { i18n } from '@/i18n'
import { notify } from '@/lib/notices'
import type { AgentHomeScan } from '@gugu/session-core/workspace-server/agent-config'
import { getAgentConfigRuntimeClient } from '@renderer/lib/agent-config/runtime-client'
import { openShellSettings } from '@renderer/lib/open-shell-settings'
import { ofMachine, replica } from '@/lib/replica'

const shown = new Set<string>()

function claimNotice(key: string): boolean {
  if (shown.has(key)) return false
  shown.add(key)
  return true
}

export async function readAgentHomeUpgradeResults(): Promise<AgentHomeScan[]> {
  const result = await (await getAgentConfigRuntimeClient()).scanAgentHomes({ upgradedOnly: true })
  if (!result.success) throw new Error('Could not read configuration migration results')
  return result.data.filter(({ upgraded, migrationSpace, migrationPreparation, nativeHistory }) => upgraded || migrationSpace || migrationPreparation || nativeHistory)
}

/** The configuration homes an upgrade changed: the first-run notice and the data-import page read this one. */
export const agentHomeUpgradeResults = replica({ name: 'agentHomeUpgradeResults', ...ofMachine, read: readAgentHomeUpgradeResults })

export function showAgentHomeUpgradeNotice(homes: readonly AgentHomeScan[]): void {
  const codex = homes.find(home => home.providerId === 'codex' && home.upgraded
    && (home.upgradeSignIn === 'copied' || home.upgradeSignIn === 'relogin'))
  if (codex) {
    showCodexReloginNotice(codex)
    homes = homes.filter(home => home !== codex || (home.upgradeIssues?.length ?? home.oldSessionsSkipped ?? 0) > 0)
  }
  showMigrationSpaceNotice(homes)
  homes = homes.filter(({ upgraded }) => upgraded)
  if (!homes.length) return
  const key = `gugu.agentHomeMigration:${JSON.stringify(homes.map(({ providerId, importedAt }) => [providerId, importedAt]))}`
  if (!claimNotice(key)) return
  try {
    if (localStorage.getItem(key)) return
    localStorage.setItem(key, '1')
  } catch { /* The in-memory key still prevents duplicate notices in this window. */ }
  const t = i18n.getFixedT(null, 'main')
  const names = new Intl.ListFormat(i18n.language).format(homes.map(({ name }) => name))
  const skipped = homes.reduce((total, home) =>
    total + (home.upgradeIssues?.length ?? home.oldSessionsSkipped ?? 0) + Number(home.upgradeSignIn === 'relogin'), 0)
  const copied = !skipped && homes.every(({ upgradeSignIn }) => upgradeSignIn === 'copied')
  notify({
    key, title: t('agentHome.migrationNoticeTitle'), tier: 'info', duration: 12000,
    description: t(copied ? 'agentHome.migrationNoticeCopied' : 'agentHome.migrationNotice', { names }),
    ...(skipped > 0 && { action: { label: t('agentHome.migrationSkipped', { count: skipped }), onClick: () => openShellSettings('data-import') } }),
  })
}

function showCodexReloginNotice(codex: AgentHomeScan): void {
  // Reach people who already dismissed the former "sign-in copied" notice.
  const key = `gugu.codexUpgradeRelogin:${codex.importedAt}`
  if (!claimNotice(key)) return
  // Closed under an older build: that build wrote this flag. Nothing writes it now; a card closed now stays in the bell.
  try { if (localStorage.getItem(key)) return } catch { /* No older flag to read. */ }
  const t = i18n.getFixedT(null, 'main')
  // Read the standing notice's text again when the language changes.
  notify({ key, title: () => t('agentHome.codexUpgradeReloginTitle', { name: codex.name }), tier: 'info', ongoing: true,
    description: () => t('agentHome.codexUpgradeRelogin'),
    action: { label: () => t('agentHome.signInSettings'), onClick: () => openShellSettings('model') },
  })
}

function showMigrationSpaceNotice(homes: readonly AgentHomeScan[]): void {
  const blocked = homes.flatMap(({ providerId, migrationSpace }) => migrationSpace ? [{ providerId, migrationSpace }] : [])
  if (!blocked.length) return
  const key = 'gugu.agentHomeMigration.space:' + JSON.stringify(blocked.map(({ providerId, migrationSpace }) => [providerId, migrationSpace]))
  if (!claimNotice(key)) return
  const t = i18n.getFixedT(null, 'main')
  const shortfall = Math.max(...blocked.map(({ migrationSpace }) => migrationSpace.shortfallBytes))
  notify({ key, title: t('agentHome.migrationDeferredTitle'), tier: 'info', duration: 12000,
    description: t('agentHome.migrationSpaceNotice', { size: Math.ceil(shortfall / 100_000_000) / 10 }),
    action: { label: t('agentHome.migrationView'), onClick: () => openShellSettings('data-import') } })
}
