import type { AgentAdapterStatus } from '@shared/core/agents/agent-payload';
import type { useSessionMessages } from '@renderer/localization/use-session-messages';

function agentVersion(version: string | null | undefined) {
  return version ? `v${version.replace(/^v/, '')}` : null;
}

/**
 * 「版本」那一格:有配对适配器的家写成「CLI vX · 适配器 vY(来源)」,未验证的再标一句;
 * 没有适配器(或老版本的远端桌面没报)就只写 CLI 的版本。
 */
export function agentVersionFact(
  version: string | null,
  adapter: AgentAdapterStatus | null,
  translate: ReturnType<typeof useSessionMessages>['translate'],
): string {
  if (!adapter) return agentVersion(version) ?? '—';
  // 两半说的是同一次配对:CLI 写配对时探到的那个版本(用户自己升级了 CLI,安装读数可能还是上一次探到的)。
  const cli = agentVersion(adapter.cliVersion ?? version);
  const tags = [translate(`agentsPage.adapterSource.${adapter.source}`)];
  if (!adapter.verified && adapter.source !== 'failed') tags.push(translate('agentsPage.adapterUnverified'));
  return translate('agentsPage.adapterVersion', {
    cli: cli ?? '—',
    adapter: agentVersion(adapter.version) ?? '—',
    source: tags.join(' · '),
  });
}
