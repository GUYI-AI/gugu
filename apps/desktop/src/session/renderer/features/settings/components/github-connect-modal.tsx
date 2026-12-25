import { ArrowRight, KeyRound, type IconComponent, Terminal } from '@/lib/icons'
import { notify } from '@/lib/notices'
import { useState } from 'react';
import { useToast } from '@renderer/lib/hooks/use-toast';
import {
  useGitHubDeviceFlowAuth,
  useImportGitHubCliAccounts,
} from '@renderer/lib/hooks/useGithubAccounts';
import { LibraryHostDialogStatus, LibraryHostFieldset, LibraryHostScope } from '@renderer/features/library/library-host-scope';
import type { LibraryHost } from '@renderer/features/library/library-host';
import { type BaseModalProps } from '@renderer/lib/modal/modal-provider';
import { useShowModal } from '@renderer/lib/modal/modal-provider';
import { Button } from '@renderer/lib/ui/button';
import {
  DialogContentArea,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@renderer/lib/ui/dialog';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { ChoiceRow } from '@renderer/lib/ui/choice-row';
import { PRODUCT_NAME } from '@renderer/lib/app-identity';
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator';

type MethodError = {
  method: 'cli' | 'device_flow';
  message: string;
} | null;

/**
 * 连接 GitHub 的两条路:从 gh CLI 导入、设备码流程。
 *
 * 从前这里还有第一张卡「用 OAuth 连接」,走的是一套外部登录服务 —— 那套账号在咕咕里
 * 根本没有入口,这张卡点下去必然失败。2026-09-10 连同整个子系统一起拆掉。
 */
export function GithubConnectModal({
  host,
  ...props
}: BaseModalProps<void> & {
  /** 资源库看的是别的机器时,连的是那台机器上的 GitHub 账号(#6264):gh 读那台机器的,设备码存到那台机器。 */
  host?: LibraryHost;
  onDeviceFlow?: () => void;
}) {
  return (
    <LibraryHostScope host={host}>
      <GithubConnectModalBody {...props} host={host} />
    </LibraryHostScope>
  );
}

function GithubConnectModalBody({ onSuccess, onClose, host, onDeviceFlow }: BaseModalProps<void> & { host?: LibraryHost; onDeviceFlow?: () => void }) {
  const { toast } = useToast();
  const deviceFlowMutation = useGitHubDeviceFlowAuth();
  const importCliAccountsMutation = useImportGitHubCliAccounts();
  const showDeviceFlow = useShowModal('githubDeviceFlowModal');
  const [cliLoading, setCliLoading] = useState(false);
  const [error, setError] = useState<MethodError>(null);
  const { translate } = useSessionMessages();

  const deviceFlowLoading = deviceFlowMutation.isPending;
  const anyLoading = cliLoading || deviceFlowLoading;

  const refreshCliAuth = async () => {
    setError(null);
    setCliLoading(true);
    try {
      const result = await importCliAccountsMutation.mutateAsync();
      if (!result.success) {
        setError({
          method: 'cli',
          message: result.error,
        });
        return;
      }

      if (result.importedAccountIds.length === 0) {
        const message = translate(result.cliOutdated ? 'github.cliOutdated' : 'github.noCliSession');
        if (host?.connectionMetadataExpected) notify({ tier: 'error',title: message });
        setError({ method: 'cli', message });
        return;
      }

      toast({
        title: translate('github.cliImported'),
        description: translate('github.cliImportedCount', {
          count: result.importedAccountIds.length,
          appName: PRODUCT_NAME,
        }),
      });
      onSuccess();
    } finally {
      setCliLoading(false);
    }
  };

  const connectDeviceFlow = () => {
    setError(null);
    if (onDeviceFlow) onDeviceFlow();
    else showDeviceFlow({ host });
    void deviceFlowMutation.mutateAsync();
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{translate('github.connectTitle')}</DialogTitle>
        <LibraryHostDialogStatus />
      </DialogHeader>
      <LibraryHostFieldset>
      <DialogContentArea>
        <ConnectMethod
          icon={Terminal}
          title={translate('github.importFromCli')}
          description={translate('github.importFromCliDescription')}
          loadingLabel={translate('github.checkingCliAccounts')}
          loading={cliLoading}
          disabled={anyLoading}
          onClick={() => void refreshCliAuth()}
          error={!host?.connectionMetadataExpected && error?.method === 'cli' ? error.message : undefined}
        />

        <ConnectMethod
          icon={KeyRound}
          title={translate('github.deviceFlow')}
          description={translate('github.deviceFlowDescription')}
          loadingLabel={translate('github.openingDeviceFlow')}
          loading={deviceFlowLoading}
          disabled={anyLoading}
          onClick={connectDeviceFlow}
          error={!host?.connectionMetadataExpected && error?.method === 'device_flow' ? error.message : undefined}
        />
      </DialogContentArea>
      </LibraryHostFieldset>
      <DialogFooter>
        <Button variant="outline" onClick={onClose} disabled={anyLoading}>
          {translate('common.cancel')}
        </Button>
      </DialogFooter>
    </>
  );
}

function ConnectMethod({ icon: Icon, title, description, loadingLabel, loading, ...props }: {
  icon: IconComponent;
  title: string;
  description: string;
  loadingLabel: string;
  loading: boolean;
  disabled: boolean;
  onClick: () => void;
  error?: string;
}) {
  return (
    <ChoiceRow
      {...props}
      title={title}
      description={description}
      aria-label={loading ? loadingLabel : title}
      icon={<Icon className="size-4 shrink-0 text-foreground-muted" />}
      end={loading ? <LoadingIndicator size="inline" className="text-foreground-muted" />
        : <ArrowRight className="size-4 shrink-0 text-foreground-muted" />}
    />
  );
}
