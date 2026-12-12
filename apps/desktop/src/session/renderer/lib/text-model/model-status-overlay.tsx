import type { useModelStatus } from '@renderer/lib/text-model/use-model';
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator';
import { useSessionMessages } from '@renderer/localization/use-session-messages';

export function ModelStatusOverlay({ status }: { status: ReturnType<typeof useModelStatus> }) {
  const { translate } = useSessionMessages();
  const message =
    status === 'error'
      ? translate('session.readFileFailed')
      : status === 'binary'
        ? translate('session.unsupportedFileFormat')
      : status === 'too-large'
        ? translate('session.fileTooLarge')
        : translate('session.loading');

  return (
    <div className="absolute inset-0 flex items-center justify-center bg-background-secondary-1 text-xs text-foreground-passive">
      <div className="flex items-center gap-2">
        {status === 'loading' ? <LoadingIndicator size="inline" /> : null}
        <span>{message}</span>
      </div>
    </div>
  );
}
