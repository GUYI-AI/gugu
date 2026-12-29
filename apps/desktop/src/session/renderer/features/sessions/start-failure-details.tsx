import { useSessionMessages } from '@renderer/localization/use-session-messages';

/** What a failed start raised, closed until asked for (`sessionStartUnreachable`). */
export function StartFailureDetails({ details }: { details: string }) {
  const { translate } = useSessionMessages();
  return (
    <details className="max-w-[64ch] text-center text-[length:var(--font-caption)]">
      <summary className="cursor-pointer opacity-60">{translate('transcript.condition.details')}</summary>
      <pre className="mt-1 max-h-40 select-text overflow-auto whitespace-pre-wrap break-all text-left font-sans opacity-60">{details}</pre>
    </details>
  );
}
