import { acpRuntimeApiContract } from '@gugu/session-core/acp';
import { createController, type EventStreamHost } from '@gugu/session-wire';
import type { AcpRuntime } from '../runtime/runtime';
import type { createHostPromptPreparation } from '../session/host-prompt-preparation';
import type { createSandboxHostAsks } from '../runtime/sandbox-host-asks';
import { createAcpProcedures } from './procedures';

/**
 * ACP runtime 只挂在私有合同上。
 *
 * ❌ 别再加一个把 renderer 合同(`acpApiContract`)直接接到 runtime 上的控制器:renderer 的
 * start 输入里没有宿主签发的那几格 —— 其中 `runContext`(#5681)决定这次会话跑哪一份 CLI,
 * 没有宿主就答不出来。那样的控制器起出来的会话要么崩,要么静默跑错一份程序。
 */
export function createAcpRuntimeController(
  runtime: AcpRuntime,
  platformSessionClosed: EventStreamHost<typeof acpRuntimeApiContract.platformSessionClosed>,
  turnCommitted: EventStreamHost<typeof acpRuntimeApiContract.turnCommitted>,
  conversationActivity: EventStreamHost<typeof acpRuntimeApiContract.conversationActivity>,
  promptSteered: EventStreamHost<typeof acpRuntimeApiContract.promptSteered>,
  forkHandshake: EventStreamHost<typeof acpRuntimeApiContract.forkHandshake>,
  agentAsked: EventStreamHost<typeof acpRuntimeApiContract.agentAsked>,
  sandboxHosts: {
    asked: EventStreamHost<typeof acpRuntimeApiContract.sandboxHostAsked>;
    answer: ReturnType<typeof createSandboxHostAsks>['answer'];
  },
  preparation: {
    messagePreviewChanged: EventStreamHost<typeof acpRuntimeApiContract.messagePreviewChanged>;
    requested: EventStreamHost<typeof acpRuntimeApiContract.nativePromptPreparationRequested>;
    settled: EventStreamHost<typeof acpRuntimeApiContract.nativePromptPreparationSettled>;
    bridge: ReturnType<typeof createHostPromptPreparation>;
  }
) {
  const procedures = createAcpProcedures(runtime);
  return createController(acpRuntimeApiContract, {
    ...procedures,
    sessions: runtime.sessionsLiveHost(),
    session: runtime.sessionLiveHost(),
    platformSessionClosed,
    turnCommitted,
    conversationActivity,
    messagePreviewChanged: preparation.messagePreviewChanged,
    promptSteered,
    forkHandshake,
    agentAsked,
    sandboxHostAsked: sandboxHosts.asked,
    answerSandboxHost: sandboxHosts.answer,
    nativePromptPreparationRequested: preparation.requested,
    nativePromptPreparationSettled: preparation.settled,
    enableNativePromptPreparation: () => preparation.bridge.enable(),
    resolveNativePromptPreparation: (input) => preparation.bridge.resolve(input),
  });
}
