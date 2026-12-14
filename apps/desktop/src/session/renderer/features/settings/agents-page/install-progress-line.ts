import { metadataSeparator } from '@/i18n/format'
import type { AgentInstallProgress } from '@gugu/session-core/workspace-server'
import { formatBytes } from '@renderer/utils/formatBytes'
import type { useSessionMessages } from '@renderer/localization/use-session-messages'

type Translate = ReturnType<typeof useSessionMessages>['translate']

const PHASE_KEYS = {
  starting: 'agentsPage.phaseStarting',
  resolving: 'agentsPage.phaseResolving',
  downloading: 'agentsPage.phaseDownloading',
  installing: 'agentsPage.phaseInstalling',
  verifying: 'agentsPage.phaseVerifying'
} as const

/**
 * 进度的比例 —— **没有分母就是 null**。
 *
 * 一处定义,两处画:面板下半格那条横条与图标网格上那圈环(#6157)。
 * ❌ 别在环那边另算一次:凑一个估算百分比正是 product spec 的禁令,
 * 而两处各写一份的那一刻,其中一处就会开始凑。
 */
function installProgressRatio(progress: AgentInstallProgress | null): number | null {
  if (!progress) return null
  const { bytesDone: done, bytesTotal: total } = progress
  return typeof done === 'number' &&
    Number.isFinite(done) &&
    done >= 0 &&
    typeof total === 'number' &&
    Number.isFinite(total) &&
    total > 0
    ? Math.min(1, done / total)
    : null
}

type InstallProgressLine = {
  /** 一行说清「在干什么、到哪了、多快、还要多久」。 */
  text: string
  /** Phase/part title and measured detail, separated for the settings row. */
  heading: string
  detail: string | null
  /** 0–1；没有分母时是 null，不能据此展示百分比。 */
  ratio: number | null
}

/**
 * 把一条实时读数翻成界面上那一行字。
 *
 * 判据（product spec）：
 * - 有分母 → 「已完成 / 总共 · 速度 · 剩余」，并给出真实比例；
 * - 没有分母 → **只报已完成量与速度**，比例返回 null；❌ 不展示估算出来的百分比。
 * - 一个字节都还没落地 → 只说阶段。此时报「0 B · 0 B/s」只会让人以为卡住了。
 */
export function installProgressLine(
  progress: AgentInstallProgress | null,
  translate: Translate
): InstallProgressLine | null {
  if (!progress) return null
  const parts: string[] = [translate(PHASE_KEYS[progress.phase])]

  const heading = parts.join(metadataSeparator())
  const detailStart = parts.length
  if (progress.sourceSwitched) parts.push(translate('agentsPage.installSourceSwitched'))
  const done = progress.bytesDone ?? 0
  if (done > 0) {
    parts.push(
      progress.bytesTotal
        ? `${formatBytes(done)} / ${formatBytes(progress.bytesTotal)}`
        : formatBytes(done)
    )
  }
  // A rate-only report has no byte count; only an explicit zero means the progress text should wait.
  const showRate = progress.bytesDone !== 0
  if (showRate && progress.bytesPerSecond) parts.push(`${formatBytes(progress.bytesPerSecond)}/s`)
  if (showRate && progress.etaSeconds !== undefined) {
    parts.push(
      progress.etaSeconds >= 60
        ? translate('agentsPage.installEtaMinutes', {
            minutes: Math.round(progress.etaSeconds / 60)
          })
        : translate('agentsPage.installEtaSeconds', { seconds: progress.etaSeconds })
    )
  }

  return {
    text: parts.join(metadataSeparator()),
    heading,
    detail: parts.slice(detailStart).join(metadataSeparator()) || null,
    ratio: installProgressRatio(progress)
  }
}
