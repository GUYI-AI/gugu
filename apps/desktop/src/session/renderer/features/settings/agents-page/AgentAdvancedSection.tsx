import { isDeepEqual } from '@gugu/session-shared';
import { useForm } from '@tanstack/react-form';
import { Plus, Trash2 } from '@/lib/icons';
import { observer } from 'mobx-react-lite';
import React, { useCallback, useEffect, useRef } from 'react';
import { parseEnvAssignmentPaste, replaceEnvEntryWithPaste } from '@renderer/lib/env-paste';
import { Button } from '@renderer/lib/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@renderer/lib/ui/select';
import { SettingsGroup, SettingsRow } from '@/components/settings/SettingsPrimitives';
import { Input } from '@renderer/lib/ui/input';
import { Switch } from '@/components/ui/Switch';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { log } from '@renderer/utils/logger';
import { useAgentSettings } from '@renderer/lib/stores/use-agent-settings';
import { RefreshFailed } from '@/components/ui/RefreshFailed';
import type { ProviderCustomConfig } from '@shared/core/app-settings';
import { OutdatedSourceBadge } from './agent-status-badge';
import type { RegistryRow } from './installation-sources';

type EnvEntry = { key: string; value: string };

interface AgentAdvancedSectionProps {
  agentId: string;
  /** This agent has been tried in the sandbox on this computer. */
  canSandbox: boolean;
  children?: React.ReactNode;
  render: (content: React.ReactNode, reset: (() => void) | undefined) => React.ReactNode;
  /** 各下载源(含版本读数)。空数组 = 这一家只有一个下载点,那一项就不摆。 */
  registries: RegistryRow[];
  /** 用户手动指定的下载源;undefined = 自动(主进程按测速选源)。 */
  registry: string | undefined;
  onRegistryChange: (registry: string | undefined) => void;
}

function makeDefaultValues(cfg: ProviderCustomConfig | undefined) {
  return {
    extraArgs: cfg?.extraArgs ?? '',
    envEntries: cfg?.env
      ? (Object.entries(cfg.env).map(([key, value]) => ({ key, value })) as EnvEntry[])
      : ([] as EnvEntry[])
  };
}

/** Settings for this agent on the selected host. The details panel includes its source selector. */
export const AgentAdvancedSection = observer(function AgentAdvancedSection({
  agentId,
  canSandbox,
  children,
  render,
  registries,
  registry,
  onRegistryChange
}: AgentAdvancedSectionProps) {
  const { translate } = useSessionMessages();
  const { value: storedConfig, isLoading, error: settingsError, retry: retrySettings, update } = useAgentSettings(agentId);

  const form = useForm({ defaultValues: makeDefaultValues(storedConfig) });

  const lastStored = useRef(makeDefaultValues(storedConfig));
  // A blur saves one field while the next is already being edited. Apply a host refresh only to clean fields.
  useEffect(() => {
    if (isLoading) return;
    const next = makeDefaultValues(storedConfig);
    const draft = form.state.values;
    if (draft.extraArgs === lastStored.current.extraArgs) form.setFieldValue('extraArgs', next.extraArgs);
    if (isDeepEqual(draft.envEntries, lastStored.current.envEntries)) form.setFieldValue('envEntries', next.envEntries);
    lastStored.current = next;
  }, [isLoading, storedConfig, form]);

  /** Changes only what it is given. A config with nothing left in it is removed by the store. */
  const save = useCallback((change: Partial<ProviderCustomConfig>, onSuccess?: () => void) => {
    update({ ...(storedConfig ?? {}), ...change }, {
      ...(onSuccess ? { onSuccess } : {}),
      onError: (err) => log.error('Failed to save agent config:', err)
    });
  }, [storedConfig, update]);

  const commit = useCallback(() => {
    const { extraArgs, envEntries } = form.state.values;
    const envRecord: Record<string, string> = {};
    for (const { key, value } of envEntries) {
      const k = key.trim();
      if (k && /^[A-Za-z_]\w*$/.test(k)) {
        envRecord[k] = value;
      }
    }

    save({
      extraArgs: extraArgs.trim() || undefined,
      env: Object.keys(envRecord).length > 0 ? envRecord : undefined
    });
  }, [form, save]);

  // The two fields of this form only: the sandbox is turned off by its own switch.
  const handleResetToDefaults = useCallback(() => {
    save({ extraArgs: undefined, env: undefined }, () => form.reset(makeDefaultValues(undefined)));
  }, [form, save]);

  const row = ({ label, control, children: below }: {
    label: React.ReactNode; control: React.ReactNode; children?: React.ReactNode;
  }) => (
    <SettingsRow
      className="!grid-cols-[auto_minmax(0,1fr)] ![grid-template-areas:'lead_body']"
      leading={<span className="w-24 text-sm text-foreground">{label}</span>}
    >
      <div className="flex justify-end">{control}</div>
      {below}
    </SettingsRow>
  );

  const registryRow = registries.length > 0 && row({
    label: translate('agentsPage.manualRegistry'),
    control: (
      <Select
        value={registry ?? ''}
        onValueChange={(value) =>
          onRegistryChange(value === '' ? undefined : String(value))
        }
      >
        <SelectTrigger
          className="w-auto"
          aria-label={translate('agentsPage.manualRegistry')}
          data-testid="registry-trigger"
        >
          <SelectValue>
            {registries.find((r) => r.registry === registry)?.label ??
              translate('agentsPage.sourceAuto')}
          </SelectValue>
        </SelectTrigger>
        <SelectContent align="start">
          <SelectItem value="">{translate('agentsPage.sourceAuto')}</SelectItem>
          {registries.map((r) => (
            <SelectItem key={r.registry} value={r.registry} disabled={r.unusable}>
              <span>{r.label}</span>
              <span className="font-mono text-xs text-foreground-muted">
                {r.unusable
                  ? translate('agentsPage.sourceMissingPlatformBuild')
                  : r.loading
                    ? translate('agentsPage.sourceVersionChecking')
                    : r.version
                      ? `v${r.version}`
                      : translate('agentsPage.sourceVersionUnknown')}
              </span>
              {r.outdated && <OutdatedSourceBadge />}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    ),
  });
  const argsRow = (
    <form.Field name="extraArgs">
      {(field) => row({
        label: <label htmlFor="agent-extraArgs">{translate('agentsPage.additionalParameters')}</label>,
        control: (
          <Input
            id="agent-extraArgs"
            className="w-full max-w-64 font-mono text-sm"
            value={field.state.value}
            onChange={(e) => field.handleChange(e.target.value)}
            onBlur={commit}
            placeholder={translate('agentsPage.additionalParametersPlaceholder')}
          />
        ),
      })}
    </form.Field>
  );
  const envRow = (
    <form.Field name="envEntries">
      {(field) => row({
        label: translate('agentsPage.environmentVariables'),
        control: (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() =>
              field.handleChange([...field.state.value, { key: '', value: '' }])
            }
          >
            <Plus className="size-3.5" />
            {translate('agentsPage.addVariable')}
          </Button>
        ),
        children: field.state.value.map((entry, i) => (
          <div key={i} className="mt-2 flex min-w-0 items-center gap-2">
            <Input
              aria-label={translate('agentsPage.envKeyPlaceholder')}
              value={entry.key}
              placeholder={translate('agentsPage.envKeyPlaceholder')}
              className="min-w-0 flex-1 font-mono text-sm"
              onChange={(e) =>
                field.handleChange(
                  field.state.value.map((v, n) =>
                    n === i ? { ...v, key: e.target.value } : v
                  )
                )
              }
              onBlur={commit}
              onPaste={(e) => {
                const pasted = parseEnvAssignmentPaste(e.clipboardData.getData('text'));
                if (!pasted.length) return;
                e.preventDefault();
                field.handleChange(replaceEnvEntryWithPaste(field.state.value, i, pasted));
              }}
            />
            <Input
              aria-label={translate('agentsPage.envValuePlaceholder')}
              value={entry.value}
              placeholder={translate('agentsPage.envValuePlaceholder')}
              className="min-w-0 flex-1 font-mono text-sm"
              onChange={(e) =>
                field.handleChange(
                  field.state.value.map((v, n) =>
                    n === i ? { ...v, value: e.target.value } : v
                  )
                )
              }
              onBlur={commit}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-8 shrink-0"
              aria-label={translate('agentsPage.removeEnvEntry')}
              onClick={() => {
                field.handleChange(field.state.value.filter((_, n) => n !== i));
                commit();
              }}
            >
              <Trash2 className="size-3.5" />
            </Button>
          </div>
        )),
      })}
    </form.Field>
  );

  const sandboxRow = (
    <SettingsRow
      title={translate('agentsPage.sandbox')}
      description={translate(canSandbox ? 'agentsPage.sandboxHint' : 'agentsPage.sandboxUntested')}
      control={
        <Switch
          aria-label={translate('agentsPage.sandbox')}
          checked={storedConfig?.sandbox === true}
          disabled={isLoading || (!canSandbox && !storedConfig?.sandbox)}
          onCheckedChange={(on) => save({ sandbox: on || undefined })}
        />
      }
    />
  );

  return render(
    <div className="space-y-2" data-testid="agent-advanced-panel">
      <RefreshFailed error={settingsError} onRetry={retrySettings} />
      <SettingsGroup>
        {argsRow}
        {envRow}
        {sandboxRow}
        {registryRow}
        {children}
      </SettingsGroup>
    </div>,
    storedConfig?.extraArgs || storedConfig?.env ? handleResetToDefaults : undefined,
  );
});
