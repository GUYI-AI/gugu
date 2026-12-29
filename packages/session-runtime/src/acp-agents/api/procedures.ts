import { trimCursorPageForTransport } from '@gugu/session-core/session-record';
import type { HistoryCursor } from '@gugu/session-core/acp/client';
import type {
  AcpAttachmentError,
  AcpCancelTurnError,
  AcpChangeQueuePromptOrderError,
  AcpDeleteQueuedPromptError,
  AcpEditQueuedPromptError,
  AcpExportRawLogError,
  AcpExportTranscriptError,
  AcpGetHistoryError,
  AcpQueuePromptError,
  AcpResolvePermissionError,
  AcpResumeSessionError,
  AcpSendPromptError,
  AcpSetModeOptionError,
  AcpSetModelOptionError,
  AcpSetPromptDraftError,
  AcpStartSessionError,
  AcpSteerQueuedPromptError,
  AcpStopBackgroundTaskError,
  AcpStopSessionError,
  AcpRuntimeStartInput,
  AttachmentMimeType,
  AttachmentRef,
  HistoryPage,
  PromptDraftUpdate,
  PromptInput,
  QueuedPromptEdit,
  ResumeResult,
} from '@gugu/session-core/acp';
import { acpFailureReason } from '@gugu/session-core/acp';
import { errorDetail, ok, type Result } from '@gugu/session-shared';
import { randomUUID } from 'node:crypto';
import { blobSourceFromBytes, WireError, type WireFile } from '@gugu/session-wire';
import type { AcpRuntime } from '../runtime/runtime';
import type { LiveSettingApplyResult } from '../session/cell-deps';

export type StartSessionInput = AcpRuntimeStartInput;
type SendPromptInput = { sessionId: string; prompt: PromptInput; steerIfBusy?: boolean; noQueue?: boolean };

export function createAcpProcedures(runtime: AcpRuntime) {
  const detachedPrompts = new Map<string, Promise<Result<{ queued: boolean }, AcpSendPromptError>>>();
  return {
    startSession(input: {
      input: StartSessionInput;
    }): Promise<Result<{ providerSessionId: string }, AcpStartSessionError>> {
      return runtime.startSession(input.input);
    },
    async resumeSession(input: {
      input: StartSessionInput & { providerSessionId: string };
    }): Promise<Result<ResumeResult, AcpResumeSessionError>> {
      const result = await runtime.resumeSession(input.input);
      return result.success ? ok(trimCursorPageForTransport(result.data)) : result;
    },
    stopSession(input: {
      sessionId: string;
      onlyIfIdle?: boolean;
      /** The engine session was replaced: drop a lost record instead of keeping it for reconnect. */
      forgetLost?: boolean;
    }): Promise<Result<void, AcpStopSessionError>> {
      return runtime.stopSession(input.sessionId, input.onlyIfIdle, input.forgetLost);
    },
    sendPrompt(input: SendPromptInput): Promise<Result<{ queued: boolean }, AcpSendPromptError>> {
      return runtime.sendPrompt(input.sessionId, input.prompt, input.steerIfBusy ? { steerIfBusy: true } : undefined);
    },
    async promptDetached(input: SendPromptInput): Promise<{
      requestId: string; queued: boolean; steered?: boolean; declined: boolean; missing?: true; busy?: true; reason?: string;
    }> {
      const declined = { requestId: '', queued: false, declined: true };
      const started = runtime.promptDetached(input.sessionId, input.prompt, {
        ...(input.steerIfBusy ? { steerIfBusy: true } : {}),
        ...(input.noQueue ? { noQueue: true } : {}),
      });
      if (!started.success) {
        if (started.error.type === 'session_busy' || started.error.type === 'conversation_not_found') {
          return declined;
        }
        throw detachedPromptError(started.error);
      }
      const completion = started.data.completion;
      void completion.catch(() => undefined);
      const admission = await started.data.admission;
      if (!admission.success) {
        if (admission.error.type === 'conversation_not_found') {
          const stopped = await runtime.stopSession(input.sessionId);
          if (!stopped.success && !runtime.adapterProvenance(input.sessionId)?.closing) {
            throw new Error(acpFailureReason(stopped.error));
          }
          return { ...declined, missing: true };
        }
        // 会话此刻不收(原位回退进行中,#7308):调用方留着消息,等它收的那一刻再投。
        // With noQueue the caller holds the prompt until the agent is idle again.
        if (admission.error.type === 'session_busy') {
          return input.noQueue ? { ...declined, busy: true } : declined;
        }
        // The cell refused it before any provider byte (a live setting failed): a definite refusal, with its reason.
        if (admission.error.type === 'invalid_state') {
          return { ...declined, reason: admission.error.message ?? admission.error.type };
        }
        throw detachedPromptError(admission.error);
      }
      const requestId = randomUUID();
      // The completion has been observed since creation; wait is a separate RPC that can arrive
      // after the provider has already failed.
      detachedPrompts.set(requestId, completion);
      return {
        requestId,
        queued: admission.data.queued,
        ...(admission.data.steered ? { steered: true } : {}),
        declined: false,
      };
    },
    async waitPromptDetached(input: { requestId: string }): Promise<{ queued: boolean }> {
      const completion = detachedPrompts.get(input.requestId);
      if (!completion) throw new Error(`detached prompt ${input.requestId} was not found`);
      detachedPrompts.delete(input.requestId);
      const result = await completion;
      if (!result.success) throw detachedPromptError(result.error);
      return result.data;
    },
    async queuePrompt(input: {
      sessionId: string;
      prompt: PromptInput;
    }): Promise<Result<{ queued: boolean }, AcpQueuePromptError>> {
      return runtime.queuePrompt(input.sessionId, input.prompt);
    },
    editQueuedPrompt(input: {
      sessionId: string;
      id: string;
      input: PromptInput;
      queueEdit?: QueuedPromptEdit | null;
    }): Result<void, AcpEditQueuedPromptError> {
      return runtime.editQueuedPrompt(input.sessionId, input.id, input.input, input.queueEdit);
    },
    deleteQueuedPrompt(input: {
      sessionId: string;
      id: string;
    }): Result<void, AcpDeleteQueuedPromptError> {
      return runtime.deleteQueuedPrompt(input.sessionId, input.id);
    },
    changeQueuePromptOrder(input: {
      sessionId: string;
      ids: string[];
    }): Result<void, AcpChangeQueuePromptOrderError> {
      return runtime.changeQueuePromptOrder(input.sessionId, input.ids);
    },
    steerQueuedPrompt(input: {
      sessionId: string;
      id: string;
    }): Promise<Result<void, AcpSteerQueuedPromptError>> {
      return runtime.steerQueuedPrompt(input.sessionId, input.id);
    },
    cancelTurn(input: { sessionId: string; turnId?: string; personStop?: true; forMessage?: true; beforeStop?: true }): Promise<Result<{ alreadyEnded: true } | null, AcpCancelTurnError>> {
      return runtime.cancelTurn(input.sessionId, input.turnId, input.personStop, input.forMessage, input.beforeStop);
    },
    finishHistoryRevert(input: { sessionId: string }): void { runtime.finishHistoryRevert(input.sessionId); },
    revertSession(input: { sessionId: string; anchor: string; restoreFiles?: boolean }) {
      return runtime.revertSession(input.sessionId, input.anchor, input.restoreFiles);
    },
    readSessionMcpStatus(input: { sessionId: string }) {
      return runtime.readSessionMcpStatus(input.sessionId);
    },
    stopBackgroundTask(input: {
      sessionId: string;
      taskId: string;
    }): Promise<Result<void, AcpStopBackgroundTaskError>> {
      return runtime.stopBackgroundTask(input.sessionId, input.taskId);
    },
    setPromptDraft(input: {
      sessionId: string;
      draft: PromptDraftUpdate;
    }): Result<void, AcpSetPromptDraftError> {
      return runtime.setPromptDraft(input.sessionId, input.draft);
    },
    adapterProvenance(input: {
      sessionId: string;
    }): { connectionKey: string; pid: number | null; closing?: true } | null {
      return runtime.adapterProvenance(input.sessionId);
    },
    setIdleCompaction(input: { enabled: boolean }): Record<string, never> {
      runtime.setIdleCompaction(input.enabled);
      return {};
    },
    announceSession(input: Parameters<AcpRuntime['announceSession']>[0]): { delivered: boolean } {
      return runtime.announceSession(input);
    },
    setModelOption(input: {
      sessionId: string;
      dimension: 'model' | 'effort' | 'fast';
      value: string;
    }): Promise<Result<LiveSettingApplyResult, AcpSetModelOptionError>> {
      return runtime.setModelOption(input.sessionId, input.dimension, input.value);
    },
    setModeOption(input: {
      sessionId: string;
      value: string;
    }): Promise<Result<LiveSettingApplyResult, AcpSetModeOptionError>> {
      return runtime.setModeOption(input.sessionId, input.value);
    },
    resolvePermission(input: {
      sessionId: string;
      requestId: string;
      optionId: string;
      note?: string;
    }): Result<void, AcpResolvePermissionError> {
      return runtime.resolvePermission(input.sessionId, input.requestId, input.optionId, input.note);
    },
    exportACPTranscript(input: {
      sessionId: string;
    }): Result<string, AcpExportTranscriptError> {
      return runtime.exportParsedTranscript(input.sessionId);
    },
    exportRawAcpLog(input: { sessionId: string }): Result<string, AcpExportRawLogError> {
      return runtime.exportRawAcpLog(input.sessionId);
    },
    async uploadAttachment(
      input: {
        uploadId?: string;
        originalPath?: string;
      },
      file: WireFile
    ): Promise<Result<AttachmentRef, AcpAttachmentError>> {
      // 字节**恒**读进来 —— ❌ 不再「有原路径就不读」(#5269)。原路径只是来历:那件东西
      // 一旦被挪走或删掉,只记指向的记录当场作废,而消息里那张图要长期画得出来。
      return runtime.uploadAttachment({
        uploadId: input.uploadId,
        data: await file.bytes(),
        mimeType: file.mimeType as AttachmentMimeType,
        name: file.name,
        originalPath: input.originalPath,
      });
    },
    async downloadAttachment(input: {
      id: string;
    }): Promise<
      Result<{ meta: AttachmentRef; source: AsyncIterable<Uint8Array> }, AcpAttachmentError>
    > {
      const result = await runtime.downloadAttachment(input.id);
      if (!result.success) return result;
      return ok({
        meta: result.data.ref,
        source: blobSourceFromBytes(result.data.data),
      });
    },
    deleteAttachment(input: { id: string }): Promise<Result<void, AcpAttachmentError>> {
      return runtime.deleteAttachment(input.id);
    },
    getStoredQueue(input: { sessionId: string }): Array<Pick<PromptInput, 'text' | 'origin'>> {
      return runtime.getStoredQueue(input.sessionId);
    },
    getHistory(input: {
      sessionId: string;
      before?: number;
      limit: number;
      changedSince?: HistoryCursor;
      contentFrom?: number;
    }): Result<HistoryPage, AcpGetHistoryError> {
      const result = runtime.getHistory(input.sessionId, input.before, input.limit, input.changedSince, input.contentFrom);
      if (!result.success) return result;
      const page = trimCursorPageForTransport(result.data);
      // Reuse cursor reset when a reconnect gap exceeds a page. Never advance past
      // omitted changes; bootstrap the latest page and leave older turns pageable.
      return ok(input.changedSince !== undefined && page.turns.length < result.data.turns.length
        ? { ...page, turns: [], nextCursor: null, reset: true }
        : page);
    },
  };
}

function detachedPromptError(error: AcpSendPromptError): Error {
  const cause = 'cause' in error ? error.cause : undefined;
  // The provider's quota or rejection text can be in the JSON-RPC cause's details. A ForegroundError's message is the
  // failed turn's words already (see turnFailedResult): its code is not one of them.
  const words = cause?.name === 'ForegroundError' ? { ...cause, code: undefined } : cause;
  const message = error.message || (words ? errorDetail(words) ?? words.message : `ACP prompt failed (${error.type})`);
  // A failure named by a code keeps it beside the words, on the cause: a plain Error does not carry one.
  if (typeof cause?.code !== 'string') return new Error(message);
  return new WireError(cause.name === 'AcpPromptCancelled' && cause.code === 'CANCELLED' ? 'CANCELLED' : 'HANDLER_ERROR', message, { cause });
}
