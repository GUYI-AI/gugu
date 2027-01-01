import { resourceLimitMessage } from '@gugu/core/cloud/resourceLimit';
import { useRef } from 'react';
import type { SessionFailure } from '@renderer/features/sessions/stores/session-failure';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { isCodexStartupFailure, creationFailureCopy } from '../session-input-failure-copy';
import { useSessionInputNotice } from '../session-input-notice';

/** Resource limits belong next to the draft. Other failures keep their shared notice and actions. */
export function CreateDeliveryError({ failure, noticeKey = 'session-create' }: { failure: SessionFailure | null; noticeKey?: string }) {
  const { translate } = useSessionMessages();
  const previousKey = useRef(noticeKey);
  const target = failure && (failure.kind === 'raw' || failure.kind === 'harness-unavailable') ? failure.target : undefined;
  const provider = failure?.kind === 'harness-unavailable' ? failure.providerId
    : failure?.kind === 'raw' && isCodexStartupFailure(failure) ? 'codex' : null;
  const key = failure
    ? target && provider ? `session-catalog:${target.machineId ?? 'local'}:${provider}:${target.leg}` : noticeKey
    : previousKey.current;
  if (failure) previousKey.current = key;
  const limit = failure?.kind === 'raw' ? resourceLimitMessage(failure.detail) : null;
  useSessionInputNotice(key, failure && !limit ? {
    title: creationFailureCopy(failure, translate), diagnostic: failure, attempt: failure,
    ...(failure.kind === 'harness-unavailable' ? { priority: 1, inheritAction: failure.reason === 'missing' } : {}),
  } : null);
  return limit ? <div role="alert" className="px-2 py-1 text-[length:var(--font-caption)] text-[var(--danger-fg)]">{limit}</div> : null;
}
