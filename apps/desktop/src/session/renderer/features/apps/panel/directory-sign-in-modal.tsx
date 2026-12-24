import { useEffect, useRef, useState } from 'react';
import { ExternalLink } from '@/lib/icons';
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator';
import { messageForUser } from '@/lib/userFacingError';
import { LibraryHostScope } from '@renderer/features/library/library-host-scope';
import type { LibraryHost } from '@renderer/features/library/library-host';
import { useMcpLibrary } from '@renderer/features/mcp/components/use-mcp-library';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { toast } from '@renderer/lib/hooks/use-toast';
import type { BaseModalProps } from '@renderer/lib/modal/modal-provider';
import { Button } from '@renderer/lib/ui/button';
import { ConfirmButton } from '@renderer/lib/ui/confirm-button';
import { DialogContentArea, DialogFooter, DialogHeader, DialogTitle } from '@renderer/lib/ui/dialog';
import type { LibraryMcpServer } from '@shared/mcp-library';

type Props = BaseModalProps<void> & {
  name: string;
  /** The entry that exists once the sign-in succeeds. */
  server: LibraryMcpServer;
  host?: LibraryHost;
};

export function DirectorySignInModal({ host, ...props }: Props) {
  return (
    <LibraryHostScope host={host}>
      <SignIn {...props} />
    </LibraryHostScope>
  );
}

/** Says what will happen and waits: the authorization page opens only from the button here. */
function SignIn({ name, server, onSuccess, onClose }: Omit<Props, 'host'>) {
  const { translate } = useSessionMessages();
  const { signIn, cancelSignIn } = useMcpLibrary();
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const waitingRef = useRef(false);
  const cancel = useRef(cancelSignIn);
  cancel.current = cancelSignIn;

  // Closing the dialog gives the sign-in up, so an approval that arrives later connects nothing.
  useEffect(() => () => {
    if (waitingRef.current) {
      waitingRef.current = false;
      void cancel.current(server.name);
    }
  }, [server.name]);

  const start = async () => {
    setError(null);
    setWaiting(true);
    waitingRef.current = true;
    try {
      const result = await signIn(server);
      if (!waitingRef.current) return;
      if (result.status === 'ok') {
        toast({ title: translate('integrations.connectedToast'), description: translate('integrations.connectedToastDescription') });
        onSuccess();
        return;
      }
      if (result.status === 'denied') setError(translate('apps.directory.signInDenied', { name }));
      else if (result.status === 'timeout') setError(translate('apps.directory.signInTimeout'));
      // The other side's or the host's own words.
      else if (result.status === 'failed') setError(result.error);
    } catch (failure) {
      if (waitingRef.current) setError(messageForUser(failure, { fallback: translate('integrations.connectFailed'), scope: 'connectors/sign-in' }));
    } finally {
      waitingRef.current = false;
      setWaiting(false);
    }
  };

  return (
    <>
      <DialogHeader showCloseButton={false}>
        <DialogTitle>{translate('integrations.connectTitleFor', { name })}</DialogTitle>
      </DialogHeader>
      <DialogContentArea className="pt-1">
        <p className="text-sm text-foreground-muted">
          {translate(waiting ? 'integrations.browserAuthWaiting' : 'integrations.browserAuthDescription', { name })}
        </p>
        {error ? <p className="text-xs text-foreground-destructive" role="alert">{error}</p> : null}
      </DialogContentArea>
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>{translate('common.cancel')}</Button>
        <ConfirmButton onClick={() => void start()} disabled={waiting} data-testid="directory-sign-in">
          {waiting ? <LoadingIndicator size="inline" className="mr-2" /> : <ExternalLink className="mr-2 h-4 w-4" />}
          {translate(error ? 'integrations.browserAuthRetry' : 'integrations.browserAuthAction')}
        </ConfirmButton>
      </DialogFooter>
    </>
  );
}
