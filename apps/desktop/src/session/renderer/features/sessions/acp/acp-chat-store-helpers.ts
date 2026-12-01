import type { QueuedPrompt, AcpRuntimeError } from '@gugu/session-core/acp/client';
import { sameTurnAs } from '@gugu/session-core/session-record/runtime-turn';
import type { TranscriptTurn } from '@gugu/session-chat-ui';
import { errorDetail } from '@gugu/session-shared';
import { AcpStartError } from '@renderer/lib/acp/acp-live-session';
import { ACP_START_FAILED, type LifeView } from '@shared/core/sessions/session-life';
import type { Session } from '@shared/core/sessions/sessions';

export function stoppedTurnId(rowId: string): string {
  return `${rowId}:stopped`;
}

export function failedTurnId(rowId: string): string {
  return `${rowId}:failed`;
}

/** The timeline's copies of a turn drawn from the runtime: the same id, or `sameTurnAs` it and not ended before it. */
export function copyOf(turn: TranscriptTurn, endedBefore: ReadonlySet<string>): (other: TranscriptTurn) => boolean {
  const same = sameTurnAs(turn);
  return other => other.id === turn.id || (!endedBefore.has(other.id) && same(other));
}

/**
 * 把失败的**病因**取出来,供日志与弹窗共用。失败的那一轮本身由转录里「回合失败」那一行说,原文在它的详情里。
 *
 * ⚠️ 这条路上的失败大多**不是 `Error` 实例** —— 它们是 Result 的错误对象
 * (`{ type, message }`)或 ACP 的 `RequestError`。原来的写法是
 * `error instanceof Error ? error.message : undefined`,于是这些一律落成 `undefined`
 * ⇒ 用户只看到一句 `Failed to send message`,而**唯一能做的动作是重试,重试永远不会成功**
 * (owner 2026-09-07 实撞:侧边聊天第一条就失败,界面一个字的线索都没有)。
 *
 * ⇒ 不带病因的失败提示,与不报错只差一层皮:它让用户以为这是偶发。
 *
 * ⚠️ **`cause` 这一层不是锦上添花** —— ACP 那侧的失败是 `acpErr.promptFailed(cause)`,形状是
 * `{ type: 'prompt_failed', cause: SerializedError }`:它**没有** `message`,于是旧写法一路落到
 * `record.type`,弹给用户的那句描述就是字面量 `prompt_failed`。真机 A/B(chole/Windows,
 * 回合进行中杀掉 codex app-server):dev 上 toast = 「Failed to send message / prompt_failed」,
 * 带上这一层 = 「Failed to send message / ACP connection closed」。
 * `depth` 只为挡住自指的 `cause`(x.cause === x)—— 那会栈溢出,而栈溢出在渲染层是白屏。
 *
 * ⚠️ 2026-09-20(#5858):`errorDataDetail` 改宽并改名成 `errorDetail` —— 它现在把**句子和
 * 结构化负载一起**交出来,而不只是 `data` 里那半句。这一侧一个字没改:精度顺序仍然只有那一份,
 * toast 与失败回合的 `outcome.detail` 读的是同一个函数,❌ 不许在这里再抄一份。
 */
export function describeFailureCause(error: unknown, depth = 0): string | undefined {
  if (depth > 3) return undefined;
  const detail = errorDetail(error);
  if (detail) return detail;
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error || undefined;
  if (error && typeof error === 'object') {
    const record = error as { message?: unknown; type?: unknown; cause?: unknown };
    if (typeof record.message === 'string' && record.message) return record.message;
    const cause = describeFailureCause(record.cause, depth + 1);
    if (cause) return cause;
    if (typeof record.type === 'string' && record.type) return record.type;
  }
  return undefined;
}

export function containsUserPrompt(turn: TranscriptTurn | null, prompt: QueuedPrompt): boolean {
  return Boolean(
    turn?.items.some(
      (item) =>
        item.kind === 'message'
        && item.role === 'user'
        && (item.id === prompt.id || item.text === prompt.text)
    )
  );
}

type StartRecord = Pick<Session, 'providerSessionId' | 'forkFromProviderSessionId'>;

/**
 * 持久分叉还没分出去时的来源 provider 会话。⚠️ 只在**还没认领首启**时发起:`providerSessionId` 一旦有值,
 * 分叉早已发生过,再发一次就会凭空多出一条分叉。侧边聊天(运行时分叉)不走这里。
 */
export function pendingPersistentFork(record: StartRecord): string | undefined {
  return record.providerSessionId == null ? record.forkFromProviderSessionId : undefined;
}

export function queuedPromptTurn(prompt: QueuedPrompt): TranscriptTurn {
  return {
    id: `queued:${prompt.id}`,
    seq: 0,
    initiator: 'user',
    items: [
      {
        kind: 'message',
        id: prompt.id,
        seq: 0,
        role: 'user',
        text: prompt.text,
        ...(prompt.files?.length ? { files: prompt.files } : {}),
        ...(prompt.annotations?.length ? { annotations: prompt.annotations } : {}),
        ...(prompt.attachments?.length
          ? {
              attachments: prompt.attachments.map((attachment, index) => ({
                id: attachment.type === 'attachment' ? attachment.id : `${prompt.id}-image-${index}`,
                name: attachment.name ?? `image-${index + 1}`,
                mimeType: attachment.mimeType,
              })),
            }
          : {}),
      },
    ],
  };
}

/** The ACP leg's typed refusal keeps its runtime error (and so the load-error remedies); any other failure its words. */
export function lifeFailureError(failure: NonNullable<LifeView['failure']>): Error {
  return failure.cause.name === ACP_START_FAILED
    ? new AcpStartError(JSON.parse(failure.cause.data as string) as AcpRuntimeError)
    : new Error(failure.message);
}
