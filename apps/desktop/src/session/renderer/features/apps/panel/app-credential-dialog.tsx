import { useId, useState } from 'react';
import type { AppCredentialChooseAsk } from '@shared/extensions/app-credentials';
import { rpc } from '@renderer/lib/ipc';
import type { BaseModalProps } from '@renderer/lib/modal/modal-provider';
import { Button } from '@renderer/lib/ui/button';
import { DialogContentArea, DialogFooter, DialogHeader, DialogTitle } from '@renderer/lib/ui/dialog';
import { Field, FieldGroup, FieldLabel } from '@renderer/lib/ui/field';
import { Input } from '@renderer/lib/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@renderer/lib/ui/select';
import { useReplica } from '@/lib/replica';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { appCredentialStates } from './app-credential-rows';

/**
 * API 65 `gugu.credentials.choose(site)`: the person's own place to give an App a credential, opened from the App's page.
 * One of their saved ones for that website, or a new one saved here (as Settings › Passwords would) and picked for the
 * App; the App's declaration says what to save and where to make it. The value goes to the vault and nowhere else.
 */
export function AppCredentialDialog({ ask, onSuccess, onClose }: BaseModalProps<void> & { ask: AppCredentialChooseAsk }) {
  const { translate } = useSessionMessages();
  const id = useId();
  const reading = useReplica(appCredentialStates, [ask.extensionId]);
  const state = reading.state === 'value' ? reading.value.find((entry) => entry.site === ask.site) : undefined;
  const [picked, setPicked] = useState<string | null>(null);
  const [name, setName] = useState(`${ask.appName} · ${ask.site}`);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const choice = picked ?? state?.chosen?.id ?? state?.choices[0]?.id ?? null;

  async function run(call: () => Promise<{ success: boolean; error?: string }>) {
    setBusy(true); setError('');
    try {
      const result = await call();
      if (!result.success) { setError(result.error ?? translate('apps.credentialUnavailable')); return; }
      await appCredentialStates.refresh(ask.extensionId);
      onSuccess();
    } finally { setBusy(false); }
  }
  const use = () => choice && run(() => rpc.extensions.setAppCredential({ extensionId: ask.extensionId, site: ask.site, credentialId: choice }));
  const save = () => run(() => rpc.extensions.saveAppCredential({ extensionId: ask.extensionId, site: ask.site, name, value }));

  return (
    <>
      <DialogHeader>
        <DialogTitle>{translate('apps.credentialChooseTitle', { app: ask.appName, site: ask.site })}</DialogTitle>
      </DialogHeader>
      <DialogContentArea className="gap-4" data-testid="app-credential-dialog">
        {ask.hint || ask.help ? (
          <p>
            {ask.hint}
            {ask.help ? <>{ask.hint ? ' ' : null}<a href={ask.help} className="underline" data-testid="app-credential-help"
              onClick={(event) => { event.preventDefault(); void rpc.app.openExternal(ask.help!); }}>{translate('apps.credentialHelp')}</a></> : null}
          </p>
        ) : null}
        {reading.state === 'error' ? <p role="alert" className="text-sm text-muted-foreground">{translate('apps.credentialUnavailable')}</p> : null}
        {state?.choices.length ? (
          <div data-slot="field" className="flex items-center gap-2">
            <Select value={choice ?? undefined} disabled={busy} onValueChange={(next) => setPicked(String(next))}>
              <SelectTrigger className="min-w-0 flex-1" data-testid="app-credential-dialog-pick" aria-label={translate('apps.credentialWhich')}>
                <SelectValue>{state.choices.find((entry) => entry.id === choice)?.label}</SelectValue>
              </SelectTrigger>
              <SelectContent align="start">
                {state.choices.map((entry) => <SelectItem key={entry.id} value={entry.id}>{entry.label}</SelectItem>)}
              </SelectContent>
            </Select>
            <Button variant="outline" disabled={busy || !choice} onClick={() => void use()}>{translate('apps.credentialUse')}</Button>
          </div>
        ) : null}
        <FieldGroup>
          <span className="font-medium text-foreground">{translate(state?.choices.length ? 'apps.credentialSaveAnother' : 'apps.credentialSaveNew', { site: ask.site })}</span>
          <Field>
            <FieldLabel htmlFor={`${id}-name`}>{translate('apps.credentialName')}</FieldLabel>
            <Input id={`${id}-name`} value={name} disabled={busy} onChange={(event) => setName(event.target.value)} />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${id}-value`}>{translate('apps.credentialValue')}</FieldLabel>
            <Input id={`${id}-value`} type="password" autoComplete="new-password" value={value} disabled={busy}
              data-testid="app-credential-dialog-value" onChange={(event) => setValue(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Enter' && name.trim() && value.trim()) void save(); }} />
            <span className="text-xs text-foreground-muted">{translate('apps.credentialKept', { site: ask.site })}</span>
          </Field>
        </FieldGroup>
        {error ? <p role="alert" className="text-foreground-destructive">{error}</p> : null}
      </DialogContentArea>
      <DialogFooter>
        <Button variant="outline" disabled={busy} onClick={onClose}>{translate('common.cancel')}</Button>
        <Button disabled={busy || !name.trim() || !value.trim()} onClick={() => void save()} data-testid="app-credential-dialog-save">{translate('apps.credentialSave')}</Button>
      </DialogFooter>
    </>
  );
}
