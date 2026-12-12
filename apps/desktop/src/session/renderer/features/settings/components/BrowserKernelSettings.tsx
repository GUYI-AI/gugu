import { useState } from 'react';
import { SettingsRow, SettingsNote } from '@/components/settings/SettingsPrimitives';
import { Button } from '@renderer/lib/ui/button';
import { Popover as PopoverParts } from '@/components/ui/Popover';
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@renderer/lib/ui/popover';
import { ToggleGroup, ToggleGroupItem } from '@renderer/lib/ui/toggle-group';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import type { BrowserKernelAction, BrowserKernelStatus } from '@shared/browser-kernel';

type Props = { status: BrowserKernelStatus; action(value: BrowserKernelAction): Promise<void>; openBrowserUse(): void; onError(error: unknown): void };

const KERNEL_ERRORS = {
  download: 'browserSettings.kernelDownloadFailed',
  verify: 'browserSettings.kernelVerifyFailed',
  failed: 'browserSettings.kernelInstallFailed',
} as const;

export function browserKernelSize(bytes: number): string {
  return `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(bytes / 1_000_000)} MB`;
}

/**
 * The initial choice asks beside the control; consent is the only action that starts a download. The Browser Use App
 * downloads it: without that App (or with it turned off or too old) the same question offers to open it instead.
 */
export function BrowserKernelSettings({ status, action, openBrowserUse, onError }: Props) {
  const { translate } = useSessionMessages();
  const [consent, setConsent] = useState(false);
  const [saving, setSaving] = useState(false);
  // A computer Chrome for Testing has no build for never shows the choice.
  if (status.provider === 'ready' && !status.supported && !status.installation) return null;
  const pending = status.phase !== 'idle';
  const downloading = status.phase === 'downloading';
  const percent = Math.min(100, Math.max(0, Math.floor(status.receivedBytes * 100 / Math.max(1, status.totalBytes))));
  const perform = (value: BrowserKernelAction) => {
    setConsent(false);
    setSaving(true);
    void action(value).catch(onError).finally(() => setSaving(false));
  };
  const standalone = <ToggleGroupItem value="standalone" disabled={saving || pending}>
    {translate('browserSettings.kernelStandalone')}
  </ToggleGroupItem>;
  const description = downloading ? translate('browserSettings.kernelDownloading', { percent })
    : status.phase === 'installing' ? translate('browserSettings.kernelInstalling')
    : status.phase === 'cancelling' ? translate('browserSettings.kernelCancelling')
    : status.installation ? translate('browserSettings.kernelInstalled', {
      version: status.installation.version, size: browserKernelSize(status.installation.installedBytes),
    }) : status.error ? translate(KERNEL_ERRORS[status.error]) : null;

  return <>
    <SettingsRow title={translate('browserSettings.kernel')} control={
      <Popover open={consent} onOpenChange={open => setConsent(open && !pending && !status.installation)}>
        <ToggleGroup value={[status.selected]} size="sm" spacing={1}
          aria-label={translate('browserSettings.kernel')} className="border-0 bg-background-secondary p-1"
          onValueChange={([value]) => {
            if (value === 'builtin') perform('builtin');
            else if (value === 'standalone') {
              if (status.installation) perform('download-and-switch');
              else setConsent(true);
            }
          }}>
          <ToggleGroupItem value="builtin" disabled={saving || status.phase === 'cancelling'}>
            {translate('browserSettings.kernelBuiltin')}
          </ToggleGroupItem>
          {status.installation ? standalone : <PopoverTrigger render={standalone} />}
        </ToggleGroup>
        <PopoverContent align="end" sideOffset={8} className="max-w-[calc(100vw-32px)] w-[340px] gap-2 p-4">
          <PopoverTitle>{translate('browserSettings.kernelConfirmTitle')}</PopoverTitle>
          {status.provider === 'ready' && status.asset ? <>
            <PopoverParts.Description className="m-0 leading-5 text-foreground-muted">{translate('browserSettings.kernelConfirmDescription', {
              size: browserKernelSize(status.asset.downloadBytes),
            })}</PopoverParts.Description>
            <div className="mt-1 flex justify-end gap-2">
              <Button variant="outline" size="sm" onClick={() => setConsent(false)}>{translate('browserSettings.kernelLater')}</Button>
              <Button size="sm" disabled={saving} onClick={() => perform('download-and-switch')}>
                {translate('browserSettings.kernelDownloadAndSwitch')}
              </Button>
            </div>
          </> : <>
            <PopoverParts.Description className="m-0 leading-5 text-foreground-muted">{translate(status.provider === 'missing' ? 'browserSettings.kernelNeedsBrowserUse'
              : status.provider === 'disabled' ? 'browserSettings.kernelBrowserUseOff' : 'browserSettings.kernelBrowserUseOutdated')}</PopoverParts.Description>
            <div className="mt-1 flex justify-end gap-2">
              <Button variant="outline" size="sm" onClick={() => setConsent(false)}>{translate('browserSettings.kernelLater')}</Button>
              <Button size="sm" onClick={() => { setConsent(false); openBrowserUse(); }}>{translate('browserSettings.kernelOpenBrowserUse')}</Button>
            </div>
          </>}
        </PopoverContent>
      </Popover>
    } />
    {(pending || status.installation || status.error) && <SettingsRow title={translate('browserSettings.kernelStandaloneRow')}
      description={description} control={<div className="flex items-center gap-2">
        {pending ? <>
          {downloading && <progress className="h-1 w-[120px] overflow-hidden rounded-sm accent-foreground"
            aria-label={translate('browserSettings.kernelDownloading', { percent })} max={status.totalBytes} value={status.receivedBytes} />}
          <Button variant="outline" size="sm" disabled={saving || status.phase === 'cancelling'} onClick={() => perform('cancel')}>
            {translate('browserSettings.kernelCancel')}
          </Button>
        </> : status.installation ? <>
          <Button variant="outline" size="sm" disabled={saving} onClick={() => perform('remove')}>{translate('browserSettings.delete')}</Button>
        </> : null}
      </div>} />}
    {status.error && status.installation && <SettingsNote tone="danger">{translate(KERNEL_ERRORS[status.error])}</SettingsNote>}
  </>;
}
