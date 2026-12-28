import { Switch } from '@/components/ui/Switch';
import { translateSessionMessage as translate } from '@renderer/localization/locale-store';

/**
 * 「隔离运行」 under the permission tiers, on desktop and phone. Not a tier: it says what the agent can touch, the tier
 * whether it asks. It is picked when the chat is created; without `onChange` the row only says whether it is on.
 */
export function IsolatedRunRow({ on, onChange, disabled }: { on: boolean; onChange?: (on: boolean) => void; disabled?: boolean }) {
  const name = translate('composer.isolatedRun');
  return (
    <div data-testid="isolated-run-row" className="flex w-72 min-w-full flex-col gap-1 px-2 py-1.5 text-xs text-foreground-muted">
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm text-foreground">{name}</span>
        {onChange
          ? <Switch aria-label={name} checked={on} disabled={disabled} onCheckedChange={onChange} />
          : <span>{translate(on ? 'composer.isolatedRunOn' : 'composer.isolatedRunOff')}</span>}
      </div>
      <p>{translate('composer.isolatedRunHint')}</p>
      <details>
        <summary className="cursor-pointer">{translate('composer.isolatedRunDetails')}</summary>
        <p className="mt-1">{translate('composer.isolatedRunDetail')}</p>
      </details>
    </div>
  );
}
