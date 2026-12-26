import { acpFailureReason, type AcpStartProgress, type AcpStartSessionError, type AcpStartStage } from '@gugu/session-core/acp';

const START_STAGE_PHRASE: Record<AcpStartStage, string> = {
  'preparing-adapter': 'preparing the ACP adapter',
  'checking-executable': 'checking the engine executable',
  'starting-engine': 'waiting for the engine to initialize',
  'opening-session': 'opening the engine session',
};

/**
 * 启动失败那一句人话:**卡在哪一步、等了多久**,然后是底层原因
 * (cause 能说的全部 > 错误自己的 message > 错误类型)。取消也是这一句,只是动词换成「取消」。
 */
export function startFailureMessage(
  error: AcpStartSessionError,
  progress: AcpStartProgress | null,
  abandoned: boolean,
  now: number,
): string {
  const reason = acpFailureReason(error);
  // Said for the person as it is, whichever step met it.
  if (!progress || (!abandoned && error.cause?.name === 'HarnessStartupError')) return reason;
  const where = START_STAGE_PHRASE[progress.stage]
    + (progress.executable ? ` (${progress.executable})` : '');
  const waited = `${((now - progress.since) / 1000).toFixed(1)}s in this step, `
    + `${((now - progress.startedAt) / 1000).toFixed(1)}s since the start began`;
  return abandoned
    ? `Start cancelled while ${where}, after ${waited}.`
    : `Start failed while ${where}, after ${waited}: ${reason}`;
}
