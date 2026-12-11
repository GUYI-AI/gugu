import { useEffect, useState } from 'react';
import { safeErrorDiagnostic } from '@/lib/userFacingError';
import { rpc } from '@renderer/lib/ipc';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { log } from '@renderer/utils/logger';

interface AppSurface {
  partition: string;
  entryUrl: string;
}

export function useAppActivation(appId: string, tabKind: string, managed = false) {
  const [surface, setSurface] = useState<AppSurface | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (managed) return;
    let disposed = false;
    setSurface(null);
    setFailed(false);
    void rpc.extensions
      // The tab kind, not just the extension: a contribution may bring its own
      // page, and without saying which tab this is every one of them would draw
      // the manifest's entry.
      .activate({ extensionId: appId, tabKind })
      .then((result) => {
        if (disposed) return;
        if (result.success && result.data) setSurface(result.data);
        // The reason is in the main process's log, not on the person's screen.
        else setFailed(true);
      })
      .catch((error: unknown) => {
        if (disposed) return;
        log.warn('Extension activation failed:', safeErrorDiagnostic(error));
        setFailed(true);
      });
    return () => {
      disposed = true;
    };
  }, [appId, tabKind, managed]);

  return { surface, failed };
}

export function AppActivationFailure() {
  const { translate } = useSessionMessages();
  return (
    <div className="flex h-full items-center justify-center px-6 text-center text-sm text-foreground-muted">
      {translate('apps.activationFailed')}
    </div>
  );
}
