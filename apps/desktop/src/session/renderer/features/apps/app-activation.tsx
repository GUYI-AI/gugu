import { useEffect, useState } from 'react';
import { messageForUser, safeErrorDiagnostic } from '@/lib/userFacingError';
import { rpc } from '@renderer/lib/ipc';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { log } from '@renderer/utils/logger';

interface AppSurface {
  partition: string;
  entryUrl: string;
}

/**
 * Why a surface is not showing. Activation failures without a message of their
 * own are worded at render time, so the effect that reports them does not have
 * to depend on the translator.
 */
type SurfaceFailure = { kind: 'activation' } | { kind: 'reported'; message: string };

export function useAppActivation(appId: string, tabKind: string, managed = false) {
  const [surface, setSurface] = useState<AppSurface | null>(null);
  const [failure, setFailure] = useState<SurfaceFailure | null>(null);

  // Activation depends on the extension, not on the current language: keeping
  // `translate` out of the dependencies is what stops a fresh translator
  // identity each render from tearing the surface down and asking again.
  useEffect(() => {
    if (managed) return;
    let disposed = false;
    setSurface(null);
    setFailure(null);
    void rpc.extensions
      // The tab kind, not just the extension: a contribution may bring its own
      // page, and without saying which tab this is every one of them would draw
      // the manifest's entry.
      .activate({ extensionId: appId, tabKind })
      .then((result) => {
        if (disposed) return;
        if (result.success && result.data) setSurface(result.data);
        else
          setFailure(
            result.error ? { kind: 'reported', message: result.error } : { kind: 'activation' }
          );
      })
      .catch((error: unknown) => {
        if (disposed) return;
        log.warn('Extension activation failed:', safeErrorDiagnostic(error));
        setFailure({ kind: 'reported', message: messageForUser(error, { fallback: translateSessionMessage('apps.activationFailed') }) });
      });
    return () => {
      disposed = true;
    };
  }, [appId, tabKind, managed]);

  return { surface, failure };
}

export function AppActivationFailure({ failure }: { failure: SurfaceFailure }) {
  const { translate } = useSessionMessages();
  return (
    <div className="flex h-full items-center justify-center px-6 text-center text-sm text-foreground-muted">
      {failure.kind === 'reported' ? failure.message : translate('apps.activationFailed')}
    </div>
  );
}
