import type { PromptInput } from '@gugu/session-core/acp/client';
import { readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import { getAcpRuntimeClient } from './runtime-process/host';
import { withDeferredMessagesBeforeAdmission } from '../sessions/session-deferred-messages';
import { err, ok, toSerializedError, type Result, type SerializedError } from '@gugu/session-shared';

type DetachedPromptOptions = Pick<
  PromptInput, 'clientMessageId' | 'sentAt' | 'coalesceKey' | 'origin' | 'hiddenContext' | 'attachments' | 'annotations' | 'pictureSizes'
> & { steerIfBusy?: boolean; noQueue?: boolean; deferredDispatch?: true };

function buildDetachedPrompt(prepared: string, opts?: DetachedPromptOptions, deferred?: string): PromptInput {
  const hiddenContext = [deferred, opts?.hiddenContext].filter(Boolean).join('\n\n');
  return {
    text: prepared,
    ...(opts?.clientMessageId ? { clientMessageId: opts.clientMessageId } : {}),
    ...(opts?.annotations?.length ? { annotations: opts.annotations } : {}),
    ...(opts?.sentAt !== undefined ? { sentAt: opts.sentAt } : {}),
    ...(hiddenContext ? { hiddenContext } : {}),
    ...(opts?.attachments?.length ? { attachments: opts.attachments } : {}),
    ...(opts?.pictureSizes ? { pictureSizes: opts.pictureSizes } : {}),
    // Inbox callers always supply the origin. Other callers may send a plain prompt or a composed envelope.
    origin: opts?.origin ?? (readDeliveryEnvelope(prepared) ? 'communication' : 'manual'),
    ...(opts?.coalesceKey ? { coalesceKey: opts.coalesceKey } : {}),
  };
}

/** A failure's own code arrives on the thrown error's `cause`; the chat's failure reason reads it here. */
function detachedFailure(error: unknown): SerializedError {
  const serialized = toSerializedError(error);
  const code = (error as { cause?: { code?: unknown } } | null)?.cause?.code;
  // A name such as `credits_exhausted`; a JSON-RPC number is not one.
  return typeof code === 'string' ? { ...serialized, code } : serialized;
}

/** Host-only admission path: return before the provider turn completes. */
export async function injectEmdashPromptDetached(
  sessionId: string,
  text: string,
  opts?: DetachedPromptOptions,
): Promise<{ outcome: 'started' | 'queued' | 'busy' | 'declined' | 'missing'; completion: Promise<Result<void, SerializedError>>; turnId?: string; reason?: string }> {
  const client = await getAcpRuntimeClient();
  // Typed turns omit hidden context; complete envelopes keep their original delivery composition.
  const separateContext = (!opts?.origin || opts.origin === 'manual') && !readDeliveryEnvelope(text);
  const result = await withDeferredMessagesBeforeAdmission(sessionId, text, (prepared, deferred) => client.promptDetached({
    sessionId,
    prompt: buildDetachedPrompt(prepared, opts, deferred),
    ...(opts?.steerIfBusy ? { steerIfBusy: true } : {}),
    ...(opts?.noQueue ? { noQueue: true } : {}),
  // A replaceable queued prompt must not take ownership of unrelated App context.
  }), Boolean(opts?.deferredDispatch || opts?.coalesceKey), separateContext);
  if (result.declined) return { outcome: result.missing ? 'missing' : result.busy ? 'busy' : 'declined', ...(result.reason ? { reason: result.reason } : {}), completion: Promise.resolve(ok(undefined)) };
  return {
    outcome: result.queued ? 'queued' : 'started',
    // Observe rejection when the RPC is created, even if admission's caller has not returned yet.
    // Its owner consumes the result; neither cancellation nor a real fault becomes an orphan rejection.
    completion: client.waitPromptDetached({ requestId: result.requestId }).then(() => ok(undefined), error => err(detachedFailure(error))),
    turnId: result.requestId,
  };
}
