import { match } from 'ts-pattern';
import { npmRegistryLabel } from '@gugu/session-core/deps';
import type { useSessionMessages } from '@renderer/localization/use-session-messages';
import type { AgentInstallError, AgentUpdateError } from '@shared/core/agents/agent-payload';

export type AgentInstallErrorPresentation = {
  message: string;
  diagnostic: string | null;
};

/**
 * The details box: the failing tool's own words (`cause`), what the installer logged (mise's log records, progress and
 * fixed tail already dropped by the main process), then the facts it reported about where it stopped and what it left
 * behind. The cause is left out when the log already says it (a failure outside a mise command logs only its cause).
 */
function commandFailurePresentation(
  message: string,
  facts: {
    cause?: string;
    output?: string;
    stage?: string;
    artifacts?: Array<{ path: string; bytes: number | null }>;
  },
): AgentInstallErrorPresentation {
  const cause = facts.cause?.trim();
  const output = facts.output?.trim();
  const diagnosticParts = [cause && !output?.includes(cause) ? cause : '', output ?? ''].filter(Boolean);
  if (facts.stage) diagnosticParts.push(`Failed at stage: ${facts.stage}`);
  for (const artifact of facts.artifacts ?? []) {
    const size = artifact.bytes === null ? 'size unavailable' : `${artifact.bytes} bytes`;
    diagnosticParts.push(`Partial install remains at ${artifact.path} (${size}).`);
  }
  return { message, diagnostic: diagnosticParts.length ? diagnosticParts.join('\n\n') : null };
}

/**
 * 文案在渲染层按错误的**类型**写,不转发主进程那边的英文 `message` —— 主进程负责事实,
 * 渲染层负责措辞。`cause` 是失败的工具自己的原话(事实,不是措辞),只进错误详情,原样显示。`translate` 缺省时退回英文,好让还没接上 i18n 的调用方和单测照常工作。
 */
type Translate = ReturnType<typeof useSessionMessages>['translate'];
type MessageKey = Parameters<Translate>[0];

type InstallFailureContext = {
  translate?: Translate;
};

const FALLBACK_COPY: Partial<Record<MessageKey, string>> = {
  'agentsPage.errPermissionDenied': 'Not enough permission to run that command.',
  'agentsPage.errCommandFailed': 'Installation did not finish. Check your network and permissions, then try again.',
  'agentsPage.errPtyOpenFailed': 'Could not open a terminal to run the command: {detail}',
  'agentsPage.errUnsupportedHost':
    'Gugu cannot install this one here. Install it yourself, then pick that copy above.',
  'agentsPage.errUnknownDependency': 'Unknown dependency: {id}',
  'agentsPage.errNoInstallCommand': 'No install command is available for {id} on this platform.',
  'agentsPage.errNoUpdateStrategy': 'No update method is available for {id}.',
  'agentsPage.errInstallCancelled':
    'Install cancelled. A partial install may remain on disk; installing again overwrites it.',
  'agentsPage.errInstallStalled':
    'The install made no progress for {minutes} min and was stopped. Check the network connection and try again.',
  'agentsPage.errNotDetectedAfterInstall':
    'The command finished, but the agent still cannot be found.',
  'agentsPage.errNotDetectedAfterUpdate':
    'The command finished, but the agent still cannot be found.',
  'agentsPage.errVersionUnchanged': 'The update ran, but {path} still reports v{version}.',
  'agentsPage.errNotNewer': 'Not updated: v{version} is not newer than the installed v{installed}. Nothing was downloaded.',
  'agentsPage.errReleaseUnavailable': 'v{version} cannot be downloaded yet: {sources}. Try again later.',
  'agentsPage.releaseSourceServes': '{source} still has v{version}',
  'agentsPage.releaseSourceUnreadable': '{source} did not answer',
  'agentsPage.releaseSourceDefault': 'The download source',
};

/** 各下载源此刻给的版本,逐个说 —— 用户要看到是哪一个源没跟上、差多少。 */
function releaseUnavailablePresentation(
  t: Translate | undefined,
  e: Extract<AgentUpdateError, { type: 'release-unavailable' }>,
): AgentInstallErrorPresentation {
  const sources = e.sources.map((s) => {
    const source = s.registry ? npmRegistryLabel(s.registry) ?? s.registry : copy(t, 'agentsPage.releaseSourceDefault');
    return s.version
      ? copy(t, 'agentsPage.releaseSourceServes', { source, version: s.version })
      : copy(t, 'agentsPage.releaseSourceUnreadable', { source });
  });
  return {
    message: copy(t, 'agentsPage.errReleaseUnavailable', { version: e.version, sources: sources.join('; ') }),
    diagnostic: null,
  };
}

function copy(
  translate: Translate | undefined,
  key: MessageKey,
  params: Record<string, string | number> = {},
): string {
  if (translate) return translate(key, params);
  return Object.entries(params).reduce(
    (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
    FALLBACK_COPY[key] ?? String(key),
  );
}

export function getAgentInstallErrorPresentation(
  error: AgentInstallError,
  context?: InstallFailureContext,
): AgentInstallErrorPresentation {
  const t = context?.translate;
  return match(error)
    .with({ type: 'permission-denied' }, (e) =>
      commandFailurePresentation(copy(t, 'agentsPage.errPermissionDenied'), e),
    )
    .with({ type: 'command-failed' }, (e) =>
      commandFailurePresentation(copy(t, 'agentsPage.errCommandFailed'), e),
    )
    .with({ type: 'cancelled' }, (e) =>
      commandFailurePresentation(copy(t, 'agentsPage.errInstallCancelled'), e),
    )
    .with({ type: 'stalled' }, (e) =>
      commandFailurePresentation(
        copy(t, 'agentsPage.errInstallStalled', {
          minutes: Math.round(e.idleMs / 60_000),
        }),
        e,
      ),
    )
    .with({ type: 'pty-open-failed' }, (e) => ({
      message: copy(t, 'agentsPage.errPtyOpenFailed', { detail: e.message }),
      diagnostic: null,
    }))
    .with({ type: 'release-unavailable' }, (e) => releaseUnavailablePresentation(t, e))
    // 这儿装不了 —— 一条命令都没跑,所以没有 diagnostic 可给(#6098)。
    .with({ type: 'unsupported-host' }, () => ({
      message: copy(t, 'agentsPage.errUnsupportedHost'),
      diagnostic: null,
    }))
    .with({ type: 'unknown-dependency' }, (e) => ({
      message: copy(t, 'agentsPage.errUnknownDependency', { id: e.id }),
      diagnostic: null,
    }))
    .with({ type: 'no-install-command' }, (e) => ({
      message: copy(t, 'agentsPage.errNoInstallCommand', { id: e.id }),
      diagnostic: null,
    }))
    .with({ type: 'not-detected-after-install' }, () => ({
      message: copy(t, 'agentsPage.errNotDetectedAfterInstall'),
      diagnostic: null,
    }))
    .exhaustive();
}

/** MutationCache 里一次安装的残留:变量、结果、抛出的异常、发起时刻。 */
type SettledInstallEntry = {
  vars: { id: string } | undefined;
  data: { success: true } | { success: false; error: AgentInstallError | AgentUpdateError } | undefined;
  error: Error | null | undefined;
  submittedAt: number;
};

/**
 * 从 MutationCache 的残留里挑出**这个 agent** 最近一次安装失败的说法。
 *
 * 三件事都是踩过的:
 * - 按 `vars.id` 过滤 —— 不过滤就会把别的 agent 的报错顶到这张卡上(缓存是整台机器共用的)。
 * - RPC 失败是**已完成的 mutation 返回 `success: false`**,不是 throw;两种都要收,只收一种
 *   会让最常见的那类失败(命令跑了但退出码非零)静默消失。
 * - 正在装时返回 null —— 重试期间不该还挂着上一次的报错。
 */
function lastSettledFor(
  entries: readonly SettledInstallEntry[],
  agentId: string,
): SettledInstallEntry | undefined {
  return entries
    .filter((e) => e.vars?.id === agentId && (e.data !== undefined || e.error))
    .sort((a, b) => a.submittedAt - b.submittedAt)
    .at(-1);
}

/**
 * 这个 agent 最近一次**成功**安装的发起时刻,没有则 null。
 *
 * 给「刚装好」用:装完卡片会从「还没有装」翻成「咕咕安装的 v…」,但版本号对第一次装的人不构成
 * 确认 —— 他不知道那个数字本来是什么。所以短暂地把「这是你刚才那一下的结果」说出来。
 */
export function pickLastInstallSuccessAt(
  entries: readonly SettledInstallEntry[],
  agentId: string,
): number | null {
  const last = lastSettledFor(entries, agentId);
  return last && !last.error && last.data?.success === true ? last.submittedAt : null;
}

export function pickLastInstallError(
  entries: readonly SettledInstallEntry[],
  agentId: string,
  isInstalling: boolean,
  context?: InstallFailureContext,
): AgentInstallErrorPresentation | null {
  return pickLastFailure(entries, agentId, isInstalling, (error) =>
    getAgentInstallErrorPresentation(error as AgentInstallError, context),
  );
}

/**
 * 最近一次**更新**失败的说法(#6101)。
 *
 * 与安装那条同一个挑法、同一套残留 —— 更新失败从前只有一条 6 秒的 toast:用户走开一会儿
 * 回来,界面显示「什么都没干过」,而日志里也一个字都没有。⇒ 同一格里留住它,直到下一次尝试。
 */
export function pickLastUpdateError(
  entries: readonly SettledInstallEntry[],
  agentId: string,
  isUpdating: boolean,
  context?: InstallFailureContext,
): AgentInstallErrorPresentation | null {
  return pickLastFailure(entries, agentId, isUpdating, (error) =>
    getAgentUpdateErrorPresentation(error as AgentUpdateError, context),
  );
}

function pickLastFailure(
  entries: readonly SettledInstallEntry[],
  agentId: string,
  busy: boolean,
  present: (error: unknown) => AgentInstallErrorPresentation,
): AgentInstallErrorPresentation | null {
  // 正在重试时不挂上一次的报错 —— 那会让用户以为新的这次已经失败了。
  if (busy) return null;
  const last = lastSettledFor(entries, agentId);
  if (!last) return null;
  if (last.error) return { message: last.error.message, diagnostic: null };
  if (last.data && last.data.success === false) return present(last.data.error);
  return null;
}

export function getAgentUpdateErrorPresentation(
  error: AgentUpdateError,
  context?: InstallFailureContext,
): AgentInstallErrorPresentation {
  const t = context?.translate;
  return match(error)
    .with({ type: 'permission-denied' }, (e) =>
      commandFailurePresentation(copy(t, 'agentsPage.errPermissionDenied'), e),
    )
    .with({ type: 'command-failed' }, (e) =>
      commandFailurePresentation(copy(t, 'agentsPage.errCommandFailed'), e),
    )
    .with({ type: 'cancelled' }, (e) =>
      commandFailurePresentation(copy(t, 'agentsPage.errInstallCancelled'), e),
    )
    .with({ type: 'stalled' }, (e) =>
      commandFailurePresentation(
        copy(t, 'agentsPage.errInstallStalled', {
          minutes: Math.round(e.idleMs / 60_000),
        }),
        e,
      ),
    )
    .with({ type: 'pty-open-failed' }, (e) => ({
      message: copy(t, 'agentsPage.errPtyOpenFailed', { detail: e.message }),
      diagnostic: null,
    }))
    .with({ type: 'release-unavailable' }, (e) => releaseUnavailablePresentation(t, e))
    // 这儿装不了 —— 一条命令都没跑,所以没有 diagnostic 可给(#6098)。
    .with({ type: 'unsupported-host' }, () => ({
      message: copy(t, 'agentsPage.errUnsupportedHost'),
      diagnostic: null,
    }))
    .with({ type: 'unknown-dependency' }, (e) => ({
      message: copy(t, 'agentsPage.errUnknownDependency', { id: e.id }),
      diagnostic: null,
    }))
    .with({ type: 'no-update-strategy' }, (e) => ({
      message: copy(t, 'agentsPage.errNoUpdateStrategy', { id: e.id }),
      diagnostic: null,
    }))
    .with({ type: 'not-detected-after-update' }, () => ({
      message: copy(t, 'agentsPage.errNotDetectedAfterUpdate'),
      diagnostic: null,
    }))
    .with({ type: 'not-newer' }, (e) => ({
      message: copy(t, 'agentsPage.errNotNewer', { version: e.version, installed: e.installed }),
      diagnostic: e.path ? `${e.path} (v${e.installed})` : null,
    }))
    .with({ type: 'version-unchanged' }, (e) => ({
      message: copy(t, 'agentsPage.errVersionUnchanged', {
        version: e.version ?? '?',
        path: e.path ?? '?',
      }),
      diagnostic: e.path ? `${e.path} (v${e.version ?? '?'})` : null,
    }))
    .exhaustive();
}
