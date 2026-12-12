import { useState } from 'react';
import { SettingsRow, SettingsNote } from '@/components/settings/SettingsPrimitives';
import { Button } from '@renderer/lib/ui/button';
import { Popover as PopoverParts } from '@/components/ui/Popover';
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@renderer/lib/ui/popover';
import { ToggleGroup, ToggleGroupItem } from '@renderer/lib/ui/toggle-group';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import type { BrowserKernelAction, BrowserKernelStatus } from '@shared/browser-kernel';

type Props = { status: BrowserKernelStatus; action(value: BrowserKernelAction): Promise<void>; openComputerUse(): void; onError(error: unknown): void };

const KERNEL_ERRORS = {
  download: 'browserSettings.kernelDownloadFailed',
  verify: 'browserSettings.kernelVerifyFailed',
  failed: 'browserSettings.kernelInstallFailed',
} as const;

export function browserKernelSize(bytes: number): string {
  return `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(bytes / 1_000_000)} MB`;
}

const PROVIDER_PROMPTS = {
  missing: 'browserSettings.kernelNeedsComputerUse',
  disabled: 'browserSettings.kernelComputerUseOff',
  unavailable: 'browserSettings.kernelInstallFailed',
  outdated: 'browserSettings.kernelComputerUseOutdated',
} as const;

const downloadPercent = (status: BrowserKernelStatus) =>
  Math.min(100, Math.max(0, Math.floor(status.receivedBytes * 100 / Math.max(1, status.totalBytes))));

/**
 * The initial choice asks beside the control; consent is the only action that starts a download. The Computer Use App
 * downloads it: without that App (or with it turned off or too old) the same question offers to open it instead.
 */
export function BrowserKernelSettings({ status, action, openComputerUse, onError }: Props) {
  const { translate } = useSessionMessages();
  const [consent, setConsent] = useState(false);
  const [saving, setSaving] = useState(false);
  // A computer Chrome for Testing has no build for never shows the choice.
  if (status.provider === 'ready' && !status.supported && !status.installation && !status.needsRepair) return null;
  const pending = status.phase !== 'idle';
  const perform = (value: BrowserKernelAction) => {
    setConsent(false);
    setSaving(true);
    void action(value).catch(onError).finally(() => setSaving(false));
  };
  const standalone = <ToggleGroupItem value="standalone" disabled={saving || pending || status.needsRepair}>
    {translate('browserSettings.kernelStandalone')}
  </ToggleGroupItem>;

  return <>
    <SettingsRow title={translate('browserSettings.kernel')} control={
      <Popover open={consent} onOpenChange={open => setConsent(open && !pending && !status.installation)}>
        <ToggleGroup value={[status.selected]} size="sm" spacing={1}
          aria-label={translate('browserSettings.kernel')} className="border-0 bg-background-secondary p-1"
          onValueChange={([value]) => {
            if (value === 'builtin') perform('builtin');
            else if (value === 'standalone') {
              if (status.installation) perform({ type: 'use-installed', version: status.installation.version });
              else setConsent(true);
            }
          }}>
          <ToggleGroupItem value="builtin" disabled={saving || status.phase === 'cancelling'}>
            {translate('browserSettings.kernelBuiltin')}
          </ToggleGroupItem>
          {status.installation ? standalone : <PopoverTrigger render={standalone} />}
        </ToggleGroup>
        <KernelQuestion status={status} saving={saving} dismiss={() => setConsent(false)}
          download={() => { if (status.asset) perform({ type: 'download-and-switch', pin: status.asset.pin }); }} openComputerUse={() => { setConsent(false); openComputerUse(); }} />
      </Popover>
    } />
    {(pending || status.installation || status.error) && <StandaloneRow status={status} saving={saving} perform={perform} />}
    {status.error && status.installation && <SettingsNote tone="danger">{translate(KERNEL_ERRORS[status.error])}</SettingsNote>}
  </>;
}

function KernelQuestion({ status, saving, dismiss, download, openComputerUse }: {
  status: BrowserKernelStatus; saving: boolean; dismiss(): void; download(): void; openComputerUse(): void;
}) {
  const { translate } = useSessionMessages();
  const ready = status.provider === 'ready' && status.asset;
  return <PopoverContent align="end" sideOffset={8} className="max-w-[calc(100vw-32px)] w-[340px] gap-2 p-4">
    <PopoverTitle>{translate('browserSettings.kernelConfirmTitle')}</PopoverTitle>
    <PopoverParts.Description className="m-0 leading-5 text-foreground-muted">
      {status.provider === 'ready'
        ? status.asset && translate('browserSettings.kernelConfirmDescription', { size: browserKernelSize(status.asset.downloadBytes) })
        : translate(PROVIDER_PROMPTS[status.provider])}
    </PopoverParts.Description>
    <div className="mt-1 flex justify-end gap-2">
      <Button variant="outline" size="sm" onClick={dismiss}>{translate('browserSettings.kernelLater')}</Button>
      {ready
        ? <Button size="sm" disabled={saving} onClick={download}>{translate('browserSettings.kernelDownloadAndSwitch')}</Button>
        : <Button size="sm" onClick={openComputerUse}>{translate('browserSettings.kernelOpenComputerUse')}</Button>}
    </div>
  </PopoverContent>;
}

function kernelDescription(status: BrowserKernelStatus, translate: ReturnType<typeof useSessionMessages>['translate']) {
  if (status.phase === 'downloading') return translate('browserSettings.kernelDownloading', { percent: downloadPercent(status) });
  if (status.phase === 'installing') return translate('browserSettings.kernelInstalling');
  if (status.phase === 'cancelling') return translate('browserSettings.kernelCancelling');
  if (status.installation) {
    return translate('browserSettings.kernelInstalled', { version: status.installation.version, size: browserKernelSize(status.installation.installedBytes) });
  }
  return status.error ? translate(KERNEL_ERRORS[status.error]) : null;
}

function StandaloneRow({ status, saving, perform }: { status: BrowserKernelStatus; saving: boolean; perform(value: BrowserKernelAction): void }) {
  const { translate } = useSessionMessages();
  const pending = status.phase !== 'idle';
  return <SettingsRow title={translate('browserSettings.kernelStandaloneRow')} description={kernelDescription(status, translate)}
    control={<div className="flex items-center gap-2">
      {pending ? <>
        {status.phase === 'downloading' && <progress className="h-1 w-[120px] overflow-hidden rounded-sm accent-foreground"
          aria-label={translate('browserSettings.kernelDownloading', { percent: downloadPercent(status) })} max={status.totalBytes} value={status.receivedBytes} />}
        <Button variant="outline" size="sm" disabled={saving || status.phase === 'cancelling'} onClick={() => perform('cancel')}>
          {translate('browserSettings.kernelCancel')}
        </Button>
      </> : status.installation || status.needsRepair
        ? <Button variant="outline" size="sm" disabled={saving} onClick={() => perform('remove')}>{translate('browserSettings.delete')}</Button>
        : null}
    </div>} />;
}
