import { observer } from 'mobx-react-lite';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  useAgentInstallationStatus,
  useInstallSourceVersions,
} from '@renderer/lib/stores/use-agent-installation-statuses';
import type {
  AgentPayload,
  Installation,
  InstallMethod,
  InstallOption,
  SelectedSource,
} from '@shared/core/agents/agent-payload';
import { sameSelection, withRegistryChoice } from '@shared/core/agents/agent-payload';
import { AgentSourceList, type SourceKind } from './AgentSourceList';
import { resolveHarnessState } from './harness-state';
import {
  describedInstallation,
  isManualRef,
  liveRefFor,
  namedProgram,
  registryRows,
  toSelection,
} from './installation-sources';
import { AgentAdvancedSection } from './AgentAdvancedSection';
import { RefreshFailed } from '@/components/ui/RefreshFailed';
import { InstallationOverrideCard } from './InstallationOverrideCard';
import { canUninstallManagedSource, managedInstallOption, resolveManagedSourceUpdate } from './agent-source-actions';
import { ManagedVersionsRow } from './ManagedVersionsRow';
import { SettingsRow } from '@/components/settings/SettingsPrimitives';
import { Button } from '@renderer/lib/ui/button';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { useAgentUninstallConfirmation } from './agent-uninstall-confirmation';
import { useAgentSwitchConfirmation } from './agent-switch-confirmation';

export type AgentInstallationHeader = {
  installed: boolean;
  program: ReactNode;
  advanced: ReactNode;
  hasUpdate: boolean;
  busy: boolean;
  reset: (() => void) | undefined;
  uninstall: (() => Promise<void>) | undefined;
};

type InstallSectionProps = {
  agentId: string;
  /** Full agent payload used to hydrate the hook before the first probe. */
  agentPayload: AgentPayload | undefined;
  /** Platform-specific install options from the agent payload. */
  installOptions: InstallOption[];
  renderPage?: (installation: AgentInstallationHeader) => ReactNode;
  manageOldVersions?: boolean;
};

/** Owns the existing install/source mutations; presentation follows the approved settings rows. */
export const InstallSection = observer(function InstallSection({
  agentId,
  agentPayload,
  installOptions,
  renderPage,
  manageOldVersions = false,
}: InstallSectionProps) {
  const { translate } = useSessionMessages();
  const { confirmation, requestUninstall } = useAgentUninstallConfirmation();
  const { confirmation: switchConfirmation, confirmSwitch } = useAgentSwitchConfirmation();
  const vm = useAgentInstallationStatus(agentId, agentPayload);
  const hasRegistryOptions = installOptions.some((option) => option.registry !== undefined);
  /**
   * 只展示各源版本和平台可用性。选源属于实际安装，不依赖设置页是否打开过。
   */
  const sourceVersions = useInstallSourceVersions(agentId, hasRegistryOptions);

  const [selectedSource, setSelectedSource] = useState<SelectedSource>(() =>
    liveRefFor(vm.used, vm.installations),
  );
  /**
   * 用户在「高级」里点开了「自定义可执行文件路径」。
   *
   * 这是一份**独立的意向**,不能由状态代答 —— 指定的是命令名(`reclaude` 这类 wrapper)时尤其
   * 要紧:代答会把它改写成一个空路径。#6087
   */
  const [manualOpen, setManualOpen] = useState(false);

  // 跟随主进程那份 `used`。
  //
  // ❌ 别拿 `sourceKey` 当"变没变"的判据:它**故意**不含下载源。拿它比,「只换了下载源」永远
  //    读作没变,读回来的下载源就被原地丢掉 —— 重启后用户发现自己指定的镜像没了。#4271
  useEffect(() => {
    if (vm.isInstalling || vm.isUpdating || !vm.used) return;
    const liveRef = liveRefFor(vm.used, vm.installations);
    setSelectedSource((prev) => (sameSelection(prev, liveRef) ? prev : liveRef));
  }, [vm.used, vm.isInstalling, vm.isUpdating]);

  // Persisted override values used as initial inputs for the override card.
  const initialPath = useMemo(() => {
    const inst = vm.installations.find((i) => i.id === 'path');
    return inst?.pathEntry ?? '';
  }, [vm.installations]);

  const initialCli = useMemo(() => {
    const inst = vm.installations.find((i) => i.id === 'cli');
    return inst?.pathEntry ?? '';
  }, [vm.installations]);

  /** 手动输入框的预填值:选中态自己带的优先,退回到持久化下来的那条记录。 */
  const manualInitialValue =
    selectedSource.kind === 'path'
      ? selectedSource.path || initialPath
      : selectedSource.kind === 'cli'
        ? selectedSource.command || initialCli
        : '';

  const isOverrideEmpty =
    isManualRef(selectedSource) &&
    ((selectedSource.kind === 'path' && !initialPath) ||
      (selectedSource.kind === 'cli' && !initialCli));

  /**
   * 卡片描述哪一份 —— 判据在 `describedInstallation`。手动指定刚打开还没填值时它给的是
   * **运行时真会跑的那一份**,所以版本号不会在副本都在的时候消失。#6101
   */
  // 用运行时真会跑的那一份判「在用」:选中的是咕咕那份、而它已经被卸掉时,运行时落回自动嗅探,
  // 面板也得跟着指到「本机找到的」—— ❌ 不能三行都空着(真机:卸掉咕咕的 Pi 之后一个「在用」都没有)。
  const describedInstall = describedInstallation({
    installations: vm.installations,
    selectedSource: liveRefFor(selectedSource, vm.installations),
    overrideEmpty: isOverrideEmpty,
  });

  /** 这一家**根本**有没有托管安装 —— 只认不装的那些家在 descriptor 上就没有装法(#6098)。 */
  const managedInstall = useMemo(
    () => managedInstallOption(installOptions, selectedSource.registry),
    [installOptions, selectedSource.registry],
  );

  const registries = useMemo(
    () => registryRows(installOptions, sourceVersions.state === 'value' ? sourceVersions.value : undefined, sourceVersions.state === 'unknown'),
    [installOptions, sourceVersions],
  );

  /** 状态判据与图标网格**同一个函数** —— ❌ 两处各算一遍就是 #6101 那格 bug 的形状。 */
  const hasUpdate = !!describedInstall?.updateAvailable;
  const state = resolveHarnessState({
    reading: vm.data?.reading ?? agentPayload?.reading ?? 'not-detected',
    status: vm.status,
    busy: vm.isInstalling || vm.isUpdating,
    updateAvailable: hasUpdate,
  });

  /**
   * 手动指定校验通过。
   *
   * 界面上只有一条输入框,填的内容决定它是路径还是命令 —— 所以**回来的 kind 才是真的**,
   * 选中态要跟着它走。不把选中态一起翻过来,存下去的就是一个空路径,重启后那次指定整个丢失。#4271
   */
  const onOverrideResolved = (installation: Installation | null) => {
    if (installation?.status !== 'available') return;
    const value = installation.pathEntry ?? '';
    const registry = selectedSource.registry ? { registry: selectedSource.registry } : {};
    const ref: SelectedSource =
      installation.id === 'cli'
        ? { kind: 'cli', command: value, ...registry }
        : { kind: 'path', path: value, ...registry };
    setSelectedSource(ref);
    void vm.setUsed(toSelection(ref, { path: value, cli: value }));
    setManualOpen(false);
  };

  const manualSlot = manualOpen && (
    <InstallationOverrideCard
      key={`${agentId}:${manualInitialValue}`}
      vm={vm}
      initialValue={manualInitialValue}
      onResolved={onOverrideResolved}
      onCancel={() => setManualOpen(false)}
    />
  );

  /** 手动指定下载源。undefined = 自动 —— 存下来的 `used` 里就不带 registry。 */
  const onRegistryChange = (registry: string | undefined) => {
    const ref = withRegistryChoice(selectedSource, registry);
    setSelectedSource(ref);
    void vm.setUsed(toSelection(ref, { path: initialPath, cli: initialCli }));
  };

  /**
   * 三种来源各是哪一份(owner 2026-09-22:「本机默认嗅探的 / 咕咕安装管理 / 自定义路径」)。
   *
   * - 咕咕管理 = 咕咕亲手装的那份(`provenance.ours`,判据见 types.ts,不是推断)。
   * - 自定义路径 = 用户指定的那一条(id 是 'path' / 'cli')。
   * - 本机找到的 = 其余里 PATH 上排第一的那份;PATH 上第一个恰好是咕咕那份时,退到别的自装副本。
   */
  const isOverride = (i: Installation) => i.id === 'path' || i.id === 'cli';
  const managedCopy = vm.installations.find((i) => i.provenance.ours === true);
  const customCopy = vm.installations.find(isOverride);
  const localCopy =
    vm.installations.find((i) => i.isActive && !i.provenance.ours && !isOverride(i)) ??
    vm.installations.find((i) => !i.provenance.ours && !isOverride(i));

  /** 「在用」= 运行时真会跑的那一份(`describedInstallation`,面板显示哪份咕咕就启动哪份)。 */
  const inUse: SourceKind | null = !describedInstall
    ? null
    : isOverride(describedInstall)
      ? 'custom'
      : describedInstall.provenance.ours
        ? 'managed'
        : 'local';

  const choose = (ref: SelectedSource, values: { path?: string; cli?: string } = {}) => {
    setSelectedSource(ref);
    void vm.setUsed(toSelection(ref, values));
  };

  /** 装一份最新的咕咕管理副本,装好才换过去。 */
  const switchToManaged = async () => {
    if (!managedInstall || !await vm.install(managedInstall.method, selectedSource.registry)) return;
    const reg = selectedSource.registry ? { registry: selectedSource.registry } : {};
    choose({ kind: 'method', method: managedInstall.method, ...reg });
  };

  /** 点哪一行就是换到哪一份;未下载的托管副本装好了才换过去。切换时保留下载源(#4271)。 */
  const onSelect = (kind: SourceKind) => {
    const reg = selectedSource.registry ? { registry: selectedSource.registry } : {};
    if (kind === 'local' && localCopy) {
      // 本机找到的就是「自动嗅探」;它不是 PATH 上第一个时才钉住那个具体文件。
      choose(localCopy.isActive
        ? { kind: 'auto', ...reg }
        : { kind: 'pinned', realpath: localCopy.realpath, ...reg });
    } else if (kind === 'managed') {
      if (managedCopy?.status !== 'available') void switchToManaged();
      else choose({ kind: 'method', method: managedCopy.provenance.kind as InstallMethod, ...reg });
    } else if (kind === 'custom' && customCopy?.pathEntry) {
      const value = customCopy.pathEntry;
      choose(customCopy.id === 'cli'
        ? { kind: 'cli', command: value, ...reg }
        : { kind: 'path', path: value, ...reg }, { path: value, cli: value });
    }
  };

  const update = resolveManagedSourceUpdate({
    agent: agentPayload,
    managedCopy,
    managedInstall,
    registry: selectedSource.registry,
  });
  const named = namedProgram(liveRefFor(selectedSource, vm.installations), describedInstall);
  /** 装咕咕那一份是要顶掉眼下这一份(别处装的,或人点名的):先问,确认了装好并换过去。 */
  const replaces = !!managedInstall && inUse !== 'managed' && (!!describedInstall || !!named);
  const askThenSwitch = async () => {
    const version = describedInstall?.latestVersion ?? agentPayload?.latestVersion;
    if (await confirmSwitch({ name: agentPayload?.name ?? agentId, version, named })) await switchToManaged();
  };
  const install = !managedInstall ? undefined : replaces
    ? () => void askThenSwitch()
    : () => void vm.install(managedInstall.method, selectedSource.registry);
  const upgrade = inUse === 'managed' && update
    ? () => void (update.kind === 'update' ? vm.update : vm.install)(update.method, update.registry)
    : inUse !== 'managed' && (describedInstall?.updateAvailable || update) ? install : undefined;
  const installed = (vm.data?.reading ?? agentPayload?.reading ?? 'not-detected') !== 'not-detected';
  const busy = vm.isInstalling || vm.isUpdating || vm.isUninstalling;
  const uninstall = canUninstallManagedSource(agentPayload, managedCopy, state) ? vm.uninstall : undefined;
  const program = <>
    <AgentSourceList vm={vm} agent={agentPayload} active={describedInstall} inUse={inUse}
      local={localCopy} managed={managedCopy} busy={busy} hasUpdate={hasUpdate || !!upgrade}
      named={named} replaces={replaces} managedOffered={!!managedInstall} install={install} upgrade={upgrade} onSelect={onSelect} />
    <RefreshFailed error={vm.statusFailure} onRetry={vm.refresh} />
    {switchConfirmation}
  </>;
  return (
    <AgentAdvancedSection agentId={agentId} canSandbox={agentPayload?.capabilities.sandbox === true} registries={registries} registry={selectedSource.registry}
      onRegistryChange={onRegistryChange} render={(advanced, reset) => renderPage ? renderPage({
        installed, program, advanced, hasUpdate: hasUpdate || !!upgrade, busy, reset,
        uninstall,
      }) : <>
        {program}
        {advanced}
        {reset && <Button size="sm" variant="ghost" disabled={busy} onClick={reset}>{translate('agentsPage.resetToDefaults')}</Button>}
        {uninstall && <Button size="sm" variant="ghost" disabled={busy} onClick={() => requestUninstall(agentPayload?.name ?? agentId, uninstall)}>{translate('apps.uninstallAction')}</Button>}
        {confirmation}
      </>}>
      {registries.length > 0 && <RefreshFailed reading={sourceVersions} />}
      <SettingsRow title={translate('agentsPage.sourceCustom')} description={customCopy?.pathEntry}
        control={<div className="flex gap-2">
          {customCopy?.status === 'available' && inUse !== 'custom' && <Button variant="ghost" size="sm" disabled={busy} onClick={() => onSelect('custom')}>{translate('agentsPage.programSwitch')}</Button>}
          <Button variant="outline" size="sm" data-testid="manual-override-open" disabled={busy} onClick={() => setManualOpen(true)}>
            {translate(customCopy ? 'agentsPage.customEdit' : 'agentsPage.sourceSpecify')}
          </Button>
        </div>}>
        {manualSlot}
      </SettingsRow>
      {manageOldVersions && managedCopy?.provenance.kind === 'mise' && <ManagedVersionsRow agentId={agentId} />}
    </AgentAdvancedSection>
  );
});
