// #6264 在别的机器上新建、选的这家那台机器上还没装:先说清发送后会先在那台机器上装(与本机「去装」不同,
// 不装在这台电脑上);发送之后换成真实进度(阶段 · 已完成 / 总共 · 速度 · 剩余,与本机安装同一行)。
// 新建框(new-session-page.tsx 的 NewSessionComposer)经 useRemoteInstallBeforeCreate 接这一截。
import type { ReactElement } from 'react';
import type { AgentProviderId } from '@gugu/session-plugins/agents';
import { valueOf } from '@/lib/replica';
import type { AgentInstallProgress } from '@gugu/session-core/workspace-server';
import { getAgentInstallErrorPresentation } from '@renderer/features/settings/agents-page/agent-install';
import { installProgressLine } from '@renderer/features/settings/agents-page/install-progress-line';
import { useAgentInstallationStatuses, useAgentInstallProgress, useInstallingAgents } from '@renderer/lib/stores/use-agent-installation-statuses';
import { useAgents } from '@renderer/lib/stores/use-agents';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { log } from '@renderer/utils/logger';

/**
 * 发送前说「发送后会先在那台机器上装好」;发送后那边在装时换成真实进度,有分母才给比例。
 */
export function remoteInstallNote(
  agent: { id: string; name: string; reading: string } | null,
  deviceLabel: string,
  installing: boolean,
  progress: AgentInstallProgress | null,
  translate: ReturnType<typeof useSessionMessages>['translate']
): { text: string; ratio: number | null } | null {
  if (!agent) return null;
  const names = { agent: agent.name, device: deviceLabel };
  if (installing) {
    const line = installProgressLine(progress?.providerId === agent.id ? progress : null, translate);
    return {
      text: line
        // 槽里是本机拼好的进度行(阶段 · 已完成/总共 · 速度 · 剩余),❌ 那台机器吐的原文。
        ? translate('remoteHost.installingDetail', { ...names, progress: line.text })
        : translate('remoteHost.installing', names),
      ratio: line?.ratio ?? null,
    };
  }
  if (agent.reading === 'not-detected') return { text: translate('remoteHost.installOnCreate', names), ratio: null };
  return null;
}

/**
 * `beforeCreate`:那台机器上没装所选的家时,建会话前先装(装不上就不建);`note`:那一行说明 / 进度。
 * `machine` 为 null(本机)时两者都缺席。
 */
export function useRemoteInstallBeforeCreate(
  machine: { deviceId: string; label: string } | null,
  providerId: string | null | undefined
): { beforeCreate: (() => Promise<void>) | undefined; note: ReactElement | null } {
  const { translate } = useSessionMessages();
  const agents = valueOf(useAgents());
  const agent = agents?.find((candidate) => candidate.id === providerId) ?? null;
  const { installAsync } = useAgentInstallationStatuses({ inline: true });
  const pending = useInstallingAgents();
  const installing = Boolean(machine && agent && pending.has(agent.id));
  const progress = useAgentInstallProgress(agent?.id ?? '', installing);
  const beforeCreate = machine && agent && (installing || agent.reading === 'not-detected') ? async () => {
    const result = await installAsync({ id: agent.id as AgentProviderId });
    if (result?.success === true) return;
    if (result?.success !== false || !result.error) throw new Error('Invalid agents.install result from remote machine');
    const { message, diagnostic } = getAgentInstallErrorPresentation(result.error, { translate });
    if (diagnostic) log.error('remote agent installation failed', { providerId: agent.id, diagnostic });
    throw new Error(message);
  } : undefined;
  const note = machine ? remoteInstallNote(agent, machine.label, installing, progress, translate) : null;
  return {
    beforeCreate,
    note: note ? (
      <div
        aria-live="polite"
        data-testid="remote-install-note"
        className="flex flex-col gap-1 border-t border-border px-4 py-2 text-xs text-[var(--em-foreground-muted)]"
      >
        <span>{note.text}</span>
        {note.ratio !== null ? <progress className="h-1 w-full accent-live" value={note.ratio} max={1} /> : null}
      </div>
    ) : null,
  };
}
