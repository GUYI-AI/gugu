import { metadataSeparator } from '@/i18n/format'
import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ChevronLeft, ChevronRight } from '@/lib/icons';
import './extensions-panel.css';
import './app-store.css';
import './app-manage-page.css';
import { ResourceMenu } from '@/components/ResourceMenu';
import { runResourceAction } from '@/lib/resourceActions';
import { Button } from '@renderer/lib/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/Collapsible';
import { InfoTooltip } from '@renderer/lib/ui/info-tooltip';
import { Switch } from '@renderer/lib/ui/switch';
import { cn } from '@renderer/utils/utils';
import type { ExtensionAgentStatus } from '@shared/extensions/agent-status';
import { givesAgentTools } from '@shared/extensions/app-places';
import type { AppSettings } from '@shared/extensions/app-settings';
import { declaredPermissions, localizedManifestText, localizedTabText, permissionSide, type DeclaredPermission } from '@shared/extensions/catalog';
import { claimedSuffixes, isOwnPage, type ExtensionManifest } from '@shared/extensions/manifest';
import type { MarketVersionHistoryEntry, MarketSourceRef } from '@shared/extensions/market';
import type { ExtensionOrigin } from '@shared/extensions/upgrade';
import type { ResourceContext } from '@shared/resource-actions';
import { AppSettingsForm } from '../app-settings-form';
import { useReplica } from '@/lib/replica';
import { Unknown } from '@/components/ui/Unknown';
import { RefreshFailed } from '@/components/ui/RefreshFailed';
import { ReadingSlot } from '@/components/ui/ReadingSlot';
import { extensionAgentSkills, extensionAgentTools, extensionDataBytes, marketVersionHistory } from '../market-replicas';
import { describeCapability, programDetails, type SessionTranslate } from '../extension-consent';
import type { ExtensionsApi } from '../extensions-host';
import type { ExtensionDisclosureLevel } from '../installed-extensions';
import { AppGivenSection } from './app-given-section';
import { AppLifecycleButton, type AppLifecycle } from './app-lifecycle-button';
import { AppMoreMenu } from './app-more-menu';
import { PermissionIcon, formatSize, listOf } from './app-product-page';
import { AppVariantList, type AppVariantRow } from './app-variant-list';
import { VersionHistorySection } from './app-version-history';
import { ExtensionMonogram } from './extension-monogram';
import type { ExtensionPendingAction } from './extension-pending';
import { AppUnreadBindingSection, type UnreadBindingApi } from './app-unread-binding-section';
import { AppCredentialRows } from './app-credential-rows';
import { InstalledRowNoticeLine, programFailureText, type InstalledRowNotice } from './installed-extension-row';

type ManagePageApi = Partial<UnreadBindingApi> & { marketHistory: (args: { extensionId: string }) => Promise<{ success: boolean; data?: MarketVersionHistoryEntry[]; error?: string }> } &
  Partial<Pick<ExtensionsApi, 'agentTools' | 'agentSkills' | 'appData'>>;

interface AppManagePageProps {
  manifest: ExtensionManifest;
  iconDataUrl?: string | null;
  enabled: boolean;
  switching?: boolean;
  completedUpdate?: { version: string };
  upToDate?: boolean;
  updateError?: string;
  onOpen?: () => void;
  focusHeading?: boolean;
  lifecycle: AppLifecycle;
  pending?: ExtensionPendingAction;
  pendingPercent?: number;
  locale: string;
  translate: SessionTranslate;
  machine?: string;
  api: ManagePageApi;
  readOnly?: boolean;
  backLabel: string;
  notice?: InstalledRowNotice;
  origin?: ExtensionOrigin;
  variants?: { active: string; variants: readonly AppVariantRow[] };
  revoked?: readonly string[];
  pendingPermissions?: readonly string[];
  agentStatus?: ExtensionAgentStatus;
  disclosure?: ExtensionDisclosureLevel;
  givenApi?: Pick<ExtensionsApi, 'appPlaces' | 'changeAppPlaces'>;
  docked?: boolean;
  /** This install's pages the person turned off (`setTabHidden`). */
  hiddenTabs?: readonly string[];
  /** This App's prompts, as the library page draws them. */
  prompts?: ReactNode;
  settingsApi?: { save: (settings: AppSettings) => Promise<{ success: boolean; data?: AppSettings; error?: string }> };
  autoUpdate?: { on: boolean; onToggle: (on: boolean) => void };
  hostKey: string;
  resource?: ResourceContext;
  /** Replaces the words above the permissions: the phone lists only what it can use. */
  permissionsNote?: string;
  onBack: () => void;
  onLifecycle: () => void;
  onInstallVersion?: (ref: MarketSourceRef) => void;
  onSwitchVariant?: (name: string) => void;
  /** Absent for one gugu ships: it cannot be switched off. */
  onToggleEnabled?: (enabled: boolean) => void;
  onToggleDock?: () => void;
  onOpenInWindow?: () => void;
  onForward?: () => void;
  onSetTabHidden?: (tab: string, hidden: boolean) => void;
  /** Opens one of the App's own pages: where `settingsTab` goes. */
  onOpenTab?: (tab: string) => void;
  onTogglePermission?: (permission: string, granted: boolean) => void;
  onDisclosureChange?: (level: ExtensionDisclosureLevel) => void;
  onBrowseReplacement?: (extensionId: string) => void;
  onClearData?: () => void;
  /** Absent when the market has no such App. */
  onViewInMarket?: () => void;
  onOpenExternal: (url: string) => void;
  onUninstall?: () => void;
}

type ManageOptions = AppManagePageProps & Required<Pick<AppManagePageProps,
  'readOnly' | 'switching' | 'revoked' | 'pendingPermissions' | 'docked' | 'hiddenTabs'
>>;
type ManageSection = { id: string; label: string; note?: string; body: ReactNode };

/**
 * 一个 App 的设置页:管「这台设备上装着的这一份」,市场上有没有它都一样能用。只读装着的 manifest 和这份的状态,市场只通过 `notice`
 * 说一句有没有新版;介绍和要不要装在市场页(app-product-page.tsx)。没内容的一节不画。手机用同一页,它管不了的那些回调就不给。
 */
export function AppManagePage(props: AppManagePageProps) {
  const {
    manifest, locale, translate, prompts, switching = false, readOnly = false,
    revoked = [], pendingPermissions = [], docked = false, hiddenTabs = [],
  } = props;
  const options = { ...props, switching, readOnly, revoked, pendingPermissions, docked, hiddenTabs };
  const { name } = localizedManifestText(manifest, locale);
  const permissions = declaredPermissions(manifest);
  const withdrawn = permissions.filter((permission) => revoked.includes(permission.key)).length;
  const disclosureSwitchId = useId();
  const programs = (manifest.contributes.mcpServers ?? []).map((server) => ('name' in server ? server.name : server.tools));
  const reads = useManagePageReads(options);
  const sections = [
    generalSection(options, name),
    versionSection(options, reads),
    settingsSection(options),
    pagesSection(options),
    agentsSection(options, reads, disclosureSwitchId, programs),
    prompts ? { id: 'prompts', label: translate('extensions.managePrompts'), note: translate('extensions.managePromptsNote'), body: prompts } : null,
    permissionsSection(options, permissions, withdrawn),
    dataSection(options, reads.dataBytes),
    sourceSection(options),
    uninstallSection(options),
  ].filter((section) => section !== null);
  const { current, pageRef, headingRef, justUpdated, selectSection } = useManageSectionNavigation(sections, props);

  return (
    // Two boxes: `.mk` is the size container, and a container query reads an ancestor, never the element itself.
    <div className="mk" ref={pageRef} data-testid="app-manage-page" data-extension-id={manifest.id}>
      <div className="mg">
      <AppManageHeader options={options} name={name} headingRef={headingRef} justUpdated={justUpdated} />
      <nav className="mg-anchors" aria-label={translate('extensions.appSettings')}>
        <span className="mg-anchors-name" title={name}>{name}</span>
        {sections.map((section) => (
          <button
            type="button"
            key={section.id}
            className={cn(current === section.id && 'is-on')}
            aria-current={current === section.id ? 'true' : undefined}
            onClick={() => selectSection(section.id)}
          >
            {section.label}
          </button>
        ))}
      </nav>
      <div className="mg-main">
        {sections.map((section) => (
          <section className="mg-sec" key={section.id} data-manage-section={section.id} data-testid={`app-manage-${section.id}`}>
            <h3>{section.label}</h3>
            {section.note ? <p className="mg-note">{section.note}</p> : null}
            <div className="mg-group">{section.body}</div>
          </section>
        ))}
      </div>
      </div>
    </div>
  );
}

function useManagePageReads(
  { manifest, hostKey, enabled, revoked, api }: Pick<ManageOptions, 'manifest' | 'hostKey' | 'enabled' | 'revoked' | 'api'>,
) {
  const [historyOpen, setHistoryOpen] = useState(false);
  const history = useReplica(marketVersionHistory, historyOpen ? [hostKey, manifest.id] : null);

  const toolsLive = enabled && givesAgentTools(manifest) && !revoked.includes('agents:tools');
  const tools = useReplica(extensionAgentTools, toolsLive && api.agentTools ? [hostKey, manifest.id, manifest.version] : null);

  const skills = useReplica(extensionAgentSkills, manifest.contributes.skills && api.agentSkills ? [hostKey, manifest.id, manifest.version] : null);

  const dataBytes = useReplica(extensionDataBytes, api.appData ? [hostKey, manifest.id] : null);

  return { historyOpen, setHistoryOpen, history, toolsLive, tools, skills, dataBytes };
}

type ManageReads = ReturnType<typeof useManagePageReads>;

function generalSection(
  { enabled, onToggleEnabled, onToggleDock, readOnly, switching, translate, docked }: ManageOptions,
  name: string,
): ManageSection | null {
  if ((onToggleEnabled && enabled) || onToggleDock) {
    return { id: 'general', label: translate('extensions.manageGeneral'), body: <>
      {onToggleEnabled && enabled ? (
        <Row title={translate('extensions.manageEnabled')} testId="app-manage-enabled">
          <Switch size="sm" checked={enabled} disabled={readOnly || switching} aria-label={translate('extensions.switchLabel', { name })} onCheckedChange={onToggleEnabled} data-testid="app-manage-switch" />
        </Row>
      ) : null}
      {onToggleDock ? <Row title={translate('extensions.managePin')} testId="app-manage-pin"><Switch size="sm" checked={docked} aria-label={translate('extensions.managePin')} onCheckedChange={onToggleDock} /></Row> : null}
    </> };
  }
  return null;
}

function versionSection(options: ManageOptions, reads: ManageReads): ManageSection | null {
  const { autoUpdate, onInstallVersion, variants, onSwitchVariant, resource, onViewInMarket, manifest, translate, readOnly, pending } = options;
  // The version itself is in the head; this section is what can be done about it, so one gugu ships has none.
  const versionManaged = autoUpdate || onInstallVersion || (variants && variants.variants.length > 1 && onSwitchVariant) || (resource && onViewInMarket);
  if (!versionManaged) return null;
  return { id: 'version', label: translate('extensions.manageVersion'), body: <>
    {autoUpdate ? (
      <Row title={translate('extensions.autoUpdate')} note={autoUpdate.on ? translate('extensions.pinHint') : translate('extensions.pinnedAt', { version: manifest.version })} testId="app-manage-auto-update">
        <Switch size="sm" checked={autoUpdate.on} disabled={readOnly} aria-label={translate('extensions.autoUpdate')} onCheckedChange={autoUpdate.onToggle} />
      </Row>
    ) : null}
    {versionHistoryRow(options, reads)}
    {variants && variants.variants.length > 1 && onSwitchVariant ? (
      <div className="mg-row is-block">
        <AppVariantList resource={resource} active={variants.active} variants={variants.variants} disabled={readOnly || pending !== undefined} translate={translate} onSwitch={onSwitchVariant} />
      </div>
    ) : null}
    {resource && onViewInMarket ? (
      <Row title={translate('extensions.manageFork')} note={translate('extensions.manageForkNote')} testId="app-manage-fork">
        <Button type="button" variant="outline" size="sm" disabled={readOnly} onClick={() => void runResourceAction('send-resource-url', resource)}>{translate('extensions.manageForkAction')}</Button>
      </Row>
    ) : null}
  </> };
}

function versionHistoryRow(
  { onInstallVersion, readOnly, manifest, autoUpdate, notice, locale, translate, onOpenExternal }:
    Pick<ManageOptions, 'onInstallVersion' | 'readOnly' | 'manifest' | 'autoUpdate' | 'notice' | 'locale' | 'translate' | 'onOpenExternal'>,
  { history, historyOpen, setHistoryOpen }: ManageReads,
) {
  if (!onInstallVersion) return null;
  return (
    <div className="mg-row is-block" data-testid="app-manage-history">
      <button type="button" className="mg-row-toggle" aria-expanded={historyOpen} onClick={() => setHistoryOpen((open) => !open)}>
        <span>{translate('extensions.detailVersionHistory')}</span>
        <ChevronRight className={cn('size-4', historyOpen && 'rotate-90')} />
      </button>
      {historyOpen ? (
        <fieldset disabled={readOnly} className="contents">
          <div className="mk-vers">
            <VersionHistorySection
              reading={history}
              extensionId={manifest.id}
              installedVersion={manifest.version}
              offeredVersion={autoUpdate?.on ? (notice?.kind === 'update' ? notice.version : manifest.version) : null}
              locale={locale}
              translate={translate}
              onOpenExternal={onOpenExternal}
              onInstallVersion={(version) => onInstallVersion({ extensionId: manifest.id, version })}
            />
          </div>
        </fieldset>
      ) : null}
    </div>
  );
}

function settingsSection(
  { manifest, settingsApi, onOpenTab, translate, hostKey, locale, enabled }: Pick<ManageOptions, 'manifest' | 'settingsApi' | 'onOpenTab' | 'translate' | 'hostKey' | 'locale' | 'enabled'>,
): ManageSection | null {
  const settingsTab = manifest.contributes.settingsTab ? manifest.contributes.tabs.find((tab) => tab.name === manifest.contributes.settingsTab) : undefined;
  if ((manifest.settings?.length && settingsApi) || (settingsTab && onOpenTab)) {
    return { id: 'settings', label: translate('extensions.manageSettings'), body: <>
      {manifest.settings?.length && settingsApi ? <div className="mg-row is-block" data-testid="app-manage-fields"><AppSettingsForm manifest={manifest} active hostKey={hostKey} save={settingsApi.save} /></div> : null}
      {settingsTab && onOpenTab ? (
        <Row title={localizedTabText(manifest, settingsTab, locale).title} note={translate('extensions.manageOwnSettingsNote')} testId="app-manage-own-settings">
          <Button type="button" variant="outline" size="sm" disabled={!enabled} onClick={() => onOpenTab(settingsTab.name)}>{translate('extensions.open')}</Button>
        </Row>
      ) : null}
    </> };
  }
  return null;
}

function pagesSection(
  { manifest, hiddenTabs, locale, translate, onSetTabHidden }: Pick<ManageOptions, 'manifest' | 'hiddenTabs' | 'locale' | 'translate' | 'onSetTabHidden'>,
): ManageSection | null {
  // ── 页面:能关的一页一行;打开文件的和消息卡片关不了,各并成一行,不重复 App 的名字 ──
  const pageTabs = manifest.contributes.tabs.filter((tab) => !tab.hostPage);
  const ownPages = pageTabs.filter((tab) => isOwnPage(manifest, tab));
  // A host page (its settings, drawn by gugu) cannot be turned off, so an App with one still opens to it.
  const allHidden = ownPages.length > 0 && manifest.contributes.tabs.every((tab) => !isOwnPage(manifest, tab) || hiddenTabs.includes(tab.name));
  const listJoin = locale.startsWith('zh') ? '、' : ', ';
  const fileTypes = [...new Set(pageTabs.flatMap((tab) => [...claimedSuffixes(tab, 'session'), ...claimedSuffixes(tab, 'chat')]))]
    .map((suffix) => (suffix === '*' ? translate('extensions.manageAnyFile') : suffix));
  const cards = pageTabs.filter((tab) => !isOwnPage(manifest, tab) && claimedSuffixes(tab, 'session').length + claimedSuffixes(tab, 'chat').length === 0);
  const pageRows = [
    ...ownPages.map((tab) => {
      const title = localizedTabText(manifest, tab, locale).title;
      return (
        <Row key={tab.name} title={title} testId={`app-manage-page-${tab.name}`}>
          {onSetTabHidden ? <Switch size="sm" checked={!hiddenTabs.includes(tab.name)} aria-label={title} onCheckedChange={(shown) => onSetTabHidden(tab.name, !shown)} /> : null}
        </Row>
      );
    }),
    ...(fileTypes.length > 0 ? [<Row key="files" title={translate('extensions.manageFileTypes')} note={fileTypes.join(listJoin)} testId="app-manage-page-files" />] : []),
    ...(cards.length > 0 ? [<Row key="cards" title={translate('extensions.managePageCard')} note={cards.map((tab) => localizedTabText(manifest, tab, locale).title).join(listJoin)} testId="app-manage-page-cards" />] : []),
  ];
  if (pageRows.length > 0) return { id: 'pages', label: translate('extensions.managePages'), note: !onSetTabHidden ? undefined : translate(allHidden ? 'extensions.managePagesAllHidden' : 'extensions.managePagesNote'), body: pageRows };
  return null;
}

function agentsSection(
  options: ManageOptions,
  { toolsLive, tools, skills }: ManageReads,
  disclosureSwitchId: string,
  programs: string[],
): ManageSection | null {
  const {
    manifest, readOnly, agentStatus, translate, givenApi, hostKey, machine, enabled,
    revoked, disclosure, onDisclosureChange, pending, api, locale,
  } = options;
  const listJoin = locale.startsWith('zh') ? '、' : ', ';
  if (!givesAgentTools(manifest)) return null;
  return { id: 'agents', label: translate('extensions.manageAgents'), body: <fieldset disabled={readOnly} className="contents">
      {agentStatus?.lastFailure ? (
        // 程序在 stderr 上的原话可能是一整段栈,不进文案(仓规 copy-leaks-internal-detail),放在悬停里。
        <Row title={<span className="text-foreground-destructive" title={agentStatus.lastFailure.stderrTail || undefined}>{programFailureText(agentStatus.lastFailure, translate)}</span>} />
      ) : null}
      {givenApi ? (
        <div className="mg-row is-block" data-testid="app-manage-given">
          <AppGivenSection hostKey={hostKey} extensionId={manifest.id} api={givenApi} machineName={machine} blocked={!enabled ? 'off' : revoked.includes('agents:tools') ? 'revoked' : undefined} />
        </div>
      ) : null}
      {disclosure && onDisclosureChange ? (
        <div className="mg-row">
          <span className="mg-row-tx is-inline">
            <label htmlFor={disclosureSwitchId}>{translate('extensions.fullDisclosureToggle')}</label>
            <InfoTooltip label={translate('extensions.fullDisclosureInfoLabel')} content={translate('extensions.fullDisclosureInfo')} />
          </span>
          <Switch id={disclosureSwitchId} size="sm" checked={disclosure === 'full'} disabled={readOnly || pending !== undefined} aria-label={translate('extensions.fullDisclosureToggle')} onCheckedChange={(full) => onDisclosureChange(full ? 'full' : 'progressive')} />
        </div>
      ) : null}
      {agentToolsRows({ api, locale, translate }, toolsLive, tools, programs)}
      {manifest.contributes.skills ? (
        <Row title={translate('extensions.manageSkills')} testId="app-manage-skills"
          note={!api.agentSkills ? translate('extensions.addsSkillsText') : <ReadingSlot reading={skills} placeholder="w-40" failed={() => translate('extensions.loadFailed')}>
            {(names) => translate(names.length > 0 ? 'extensions.manageSkillsNote' : 'extensions.addsSkillsText', { skills: names.join(listJoin) })}
          </ReadingSlot>} />
      ) : null}
      {manifest.contributes.instructions ? (
        <Collapsible data-slot="collapsible" className="mg-row is-block" data-testid="app-product-instructions">
          <CollapsibleTrigger data-slot="collapsible-trigger" className="mg-row-toggle">
            <span>{translate('extensions.addsInstructions')}</span>
            <ChevronRight className="size-4" />
          </CollapsibleTrigger>
          <CollapsibleContent data-slot="collapsible-content"><p className="mg-fold">{manifest.contributes.instructions}</p></CollapsibleContent>
        </Collapsible>
      ) : null}
    </fieldset> };
}

function agentToolsRows(
  { api, locale, translate }: Pick<ManageOptions, 'api' | 'locale' | 'translate'>,
  toolsLive: boolean,
  tools: ManageReads['tools'],
  programs: string[],
) {
  return <>
    {programs.length > 0 ? (
      // Live and not read yet: what decides the heading (how many tools) is unknown, so its place, ❌ 「给 agent 的工具」 first.
      toolsLive && api.agentTools && tools.state === 'unknown' ? <Row title={<Unknown className="w-24" />} testId="app-manage-tools" />
      : tools.state === 'value' && tools.value && tools.value.length > 0 ? (
        <Collapsible data-slot="collapsible" className="mg-row is-block" data-testid="app-manage-tools">
          <CollapsibleTrigger data-slot="collapsible-trigger" className="mg-row-toggle">
            <span>{translate('extensions.manageTools', { n: String(tools.value.length) })}</span>
            <ChevronRight className="size-4" />
          </CollapsibleTrigger>
          <CollapsibleContent data-slot="collapsible-content">
            <span className="mk-tools">
              {tools.value.map((tool) => (
                <span className="contents" key={tool.name}>
                  <code title={tool.about ?? undefined}>{tool.name}</code>
                  <i>{tool.about ?? ''}</i>
                </span>
              ))}
            </span>
          </CollapsibleContent>
        </Collapsible>
      ) : (
        // Not live, or it says none: what it adds when on (❌ 「开着时这里列出工具」, AP3).
        <Row title={translate('extensions.addsTools')} note={tools.state === 'error' ? translate('extensions.loadFailed')
          : translate('extensions.addsToolsWhenOn', { programs: listOf(programs, locale) })} testId="app-manage-tools" />
      )
    ) : null}
    {programs.length > 0 && tools.state === 'value'
      ? <RefreshFailed reading={tools} /> : null}
  </>;
}

function permissionsSection(options: ManageOptions, permissions: DeclaredPermission[], withdrawn: number): ManageSection {
  const { permissionsNote, translate, onTogglePermission, readOnly, manifest, machine, enabled } = options;
  return { id: 'permissions', label: translate('extensions.detailPermissions'), note: permissionsNote ?? (withdrawn > 0
    ? translate('extensions.permissionsWithdrawnNote', { count: permissions.length, revoked: withdrawn })
    : translate(permissions.length === 0 ? 'extensions.permissionsNoteNone' : onTogglePermission ? 'extensions.permissionsNoteAsked' : 'extensions.permissionsNoteInstall')), body: permissions.length === 0
    ? <Row title={translate('extensions.permissionsNone')} />
    : <fieldset disabled={readOnly} className="contents">{permissions.map((permission) => permissionRow(options, permission))}
      {/* API 61: this computer's vault; another machine's App page does not reach it. */}
      {manifest.permissions?.credentials?.length && onTogglePermission && !machine ?
        <AppCredentialRows extensionId={manifest.id} hosts={manifest.permissions.network ?? []} translate={translate} disabled={readOnly || !enabled} /> : null}</fieldset> };
}

function permissionRow(
  { revoked, manifest, translate, machine, api, readOnly, enabled, pending, onTogglePermission, pendingPermissions }: ManageOptions,
  permission: DeclaredPermission,
) {
  const off = revoked.includes(permission.key);
  const commands = permission.kind === 'capability' && permission.key === 'agents:tools' ? programDetails(manifest, translate) : undefined;
  return (
    <div className={cn('mg-row mk-pl mg-permission', off && 'is-revoked')} key={permission.key} data-testid={`app-permission-${permission.key}`}>
      <PermissionIcon permission={permission} side={permissionSide(permission)} />
      <span>
        {permission.kind === 'network'
          ? translate('extensions.permissionsNetwork', { hosts: permission.host })
          : describeCapability(permission.key, manifest, translate, machine)}
        {permission.key === 'chat:unread' && manifest.permissions?.bindings?.[0] && api.unreadBindingChoices && api.setUnreadBinding ?
          <AppUnreadBindingSection extensionId={manifest.id} name={manifest.permissions.bindings[0].name}
            api={{ unreadBindingChoices: api.unreadBindingChoices, setUnreadBinding: api.setUnreadBinding }} translate={translate}
            disabled={readOnly || !enabled || off || pending !== undefined} /> : null}
        {commands ? <pre>{`${commands.caption}\n${commands.lines.join('\n')}`}</pre> : null}
      </span>
      {onTogglePermission ? (
        <Button type="button" variant="outline" size="sm" disabled={readOnly || pending !== undefined || pendingPermissions.includes(permission.key)} onClick={() => onTogglePermission(permission.key, off)}>
          {translate(off ? 'extensions.restore' : 'extensions.revoke')}
        </Button>
      ) : null}
    </div>
  );
}

function dataSection(
  { api, onClearData, readOnly, translate }: Pick<ManageOptions, 'api' | 'onClearData' | 'readOnly' | 'translate'>,
  dataBytes: ManageReads['dataBytes'],
): ManageSection | null {
  if (api.appData && onClearData) {
    return { id: 'data', label: translate('extensions.manageData'), body: (
      <Row title={translate('extensions.manageDataRow')} note={translate('extensions.manageDataNote')} testId="app-manage-data">
        <span className="mg-value"><ReadingSlot reading={dataBytes} placeholder="w-12" failed={() => translate('extensions.manageDataUnreadable')}>
          {(bytes) => (bytes === 0 ? translate('extensions.manageDataNone') : formatSize(bytes))}
        </ReadingSlot></span>
        <Button type="button" variant="outline" size="sm" disabled={readOnly} onClick={onClearData} data-testid="app-manage-data-clear">{translate('extensions.manageDataClear')}</Button>
      </Row>
    ) };
  }
  return null;
}

function sourceSection(
  { manifest, origin, translate, onViewInMarket, onOpenExternal }: Pick<ManageOptions, 'manifest' | 'origin' | 'translate' | 'onViewInMarket' | 'onOpenExternal'>,
): ManageSection {
  const links = [
    manifest.homepage && { label: translate('extensions.linkHomepage'), href: manifest.homepage },
    manifest.repository && { label: translate('extensions.linkRepository'), href: manifest.repository },
  ].filter((entry): entry is { label: string; href: string } => Boolean(entry));
  return { id: 'source', label: translate('extensions.manageSource'), body: <>
    <Row title={translate(`extensions.origin.${origin ?? 'unknown'}`)} note={manifest.author} testId="app-manage-origin">
      {onViewInMarket ? <Button type="button" variant="outline" size="sm" onClick={onViewInMarket} data-testid="app-manage-market">{translate('extensions.viewInMarket')}</Button> : null}
    </Row>
    <Row title={translate('extensions.manageTechnical')} note={[manifest.id, translate('extensions.manageApi', { version: String(manifest.apiVersion) }), manifest.license && `${translate('extensions.infoLicense')} ${manifest.license}`].filter(Boolean).join(metadataSeparator())} testId="app-manage-technical">
      {links.map((link) => <Button type="button" variant="outline" size="sm" key={link.href} onClick={() => onOpenExternal(link.href)}>{link.label}</Button>)}
    </Row>
  </> };
}

function uninstallSection(
  { onUninstall, translate, readOnly, pending }: Pick<ManageOptions, 'onUninstall' | 'translate' | 'readOnly' | 'pending'>,
): ManageSection | null {
  if (onUninstall) {
    return { id: 'uninstall', label: translate('extensions.uninstallAction'), body: (
      <Row title={translate('extensions.manageUninstall')} note={translate('extensions.manageUninstallNote')} testId="app-manage-uninstall">
        <Button type="button" variant="destructive" size="sm" disabled={readOnly || pending !== undefined} onClick={onUninstall} data-testid="app-manage-uninstall-action">{translate('extensions.uninstallAction')}</Button>
      </Row>
    ) };
  }
  return null;
}

function useManageSectionNavigation(sections: ManageSection[], { completedUpdate, focusHeading }: AppManagePageProps) {
  // 左边那一列标出正看着哪一节:滚到顶上的最后一节;到底了是最后一节。点了哪节就是哪节(到底了那节顶不到上面),直到人自己再滚。
  const [current, setCurrent] = useState(sections[0]!.id);
  const anchors = sections.map((section) => section.id).join(' ');
  const pageRef = useRef<HTMLDivElement>(null);
  const resultOnEntry = useRef(completedUpdate);
  const justUpdated = !!completedUpdate && completedUpdate !== resultOnEntry.current;
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (focusHeading) headingRef.current?.focus({ preventScroll: true }); }, [focusHeading]);
  const clicked = useRef(false);
  // The box that scrolls outlives this page: arriving from anywhere starts at the top, not where the last page was left.
  useEffect(() => { const scroller = scrollParent(pageRef.current); if (scroller) scroller.scrollTop = 0; }, []);
  useEffect(() => {
    const scroller = scrollParent(pageRef.current);
    if (!scroller) return;
    const nodes = [...scroller.querySelectorAll<HTMLElement>('[data-manage-section]')];
    const onScroll = () => {
      if (clicked.current) return;
      const top = scroller.getBoundingClientRect().top + 80;
      const atEnd = scroller.scrollTop > 0 && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2;
      const seen = atEnd ? nodes.at(-1) : nodes.filter((node) => node.getBoundingClientRect().top <= top).at(-1);
      setCurrent((seen ?? nodes[0])!.getAttribute('data-manage-section')!);
    };
    const release = () => { clicked.current = false; };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    for (const event of ['wheel', 'touchmove', 'keydown', 'pointerdown'] as const) scroller.addEventListener(event, release, { passive: true });
    return () => {
      scroller.removeEventListener('scroll', onScroll);
      for (const event of ['wheel', 'touchmove', 'keydown', 'pointerdown'] as const) scroller.removeEventListener(event, release);
    };
  }, [anchors]);

  const selectSection = (id: string) => {
    clicked.current = true;
    setCurrent(id);
    document.querySelector(`[data-manage-section="${id}"]`)?.scrollIntoView({ block: 'start' });
  };
  return { current, pageRef, headingRef, justUpdated, selectSection };
}

function AppManageHeader({ options, name, headingRef, justUpdated }: {
  options: ManageOptions;
  name: string;
  headingRef: RefObject<HTMLHeadingElement | null>;
  justUpdated: boolean;
}) {
  const {
    onBack, backLabel, resource, manifest, iconDataUrl, machine, origin, enabled, translate, readOnly, lifecycle, upToDate,
    updateError, pending, pendingPercent, onLifecycle, onOpen, docked, onOpenInWindow, onForward, onToggleEnabled,
  } = options;
  return (
    <div className="mg-top">
      <button type="button" className="mk-back" onClick={onBack} data-testid="app-manage-back">
        <ChevronLeft className="size-3.5" />
        {backLabel}
      </button>
      <ResourceMenu resource={resource ?? { kind: 'app', target: { kind: 'app-detail', extensionId: manifest.id } }}>
        <header className="mg-head">
          <span className="mk-icon is-56"><ExtensionMonogram name={name} iconDataUrl={iconDataUrl} /></span>
          <div className="mg-head-tx">
            <h2 ref={headingRef} tabIndex={-1} title={name}>{name}</h2>
            <p>{[`v${manifest.version}`, machine, origin === 'preinstalled' ? translate('extensions.manageBuiltIn') : enabled ? undefined : translate('extensions.switchedOff')].filter(Boolean).join(metadataSeparator())}</p>
          </div>
          <fieldset disabled={readOnly} className="mg-head-acts">
            <AppLifecycleButton primary={lifecycle?.kind === 'update' || (lifecycle?.kind === 'open' && upToDate) || justUpdated} retry={!!updateError} state={lifecycle} pending={pending} percent={pendingPercent} disabled={readOnly} translate={translate} onClick={onLifecycle} testId="app-manage-action" />
            {onOpen && <Button data-testid="app-manage-open" type="button" variant="outline" size="sm" disabled={!!pending || readOnly} onClick={onOpen}>{translate('extensions.open')}</Button>}
            <AppMoreMenu name={name} enabled={enabled} docked={docked} disabled={readOnly || pending !== undefined} translate={translate} resource={resource} onOpenInWindow={onOpenInWindow} onForward={onForward} testId="app-manage-more" />
          </fieldset>
        </header>
      </ResourceMenu>
      {!enabled && onToggleEnabled ? <div className="mk-banner" data-testid="app-manage-off">{translate('extensions.manageEnabledOffNote')}</div> : null}
      {manageStatusBanners(options, justUpdated)}
    </div>
  );
}

function manageStatusBanners(
  { updateError, notice, upToDate, translate, manifest, readOnly, onInstallVersion, lifecycle, onBrowseReplacement }: ManageOptions,
  justUpdated: boolean,
) {
  return <>
    {updateError ? <div className="mk-banner is-warn" role="alert">{updateError}</div>
      : !notice && (justUpdated || upToDate) ? <div className="mk-banner" role="status">
        {justUpdated ? translate('extensions.updatedTo', { version: manifest.version }) : translate('extensions.upToDate')}
      </div> : null}
    {notice ? (
      <fieldset disabled={readOnly && notice.kind !== 'forkBehind'} className="contents">
        <div className={cn('mk-banner', notice.kind !== 'forkBehind' && notice.kind !== 'update' && notice.kind !== 'gone' && 'is-warn')} data-testid="app-manage-notice">
          <InstalledRowNoticeLine
            notice={notice}
            installedVersion={manifest.version}
            translate={translate}
            onInstallVersion={onInstallVersion && !(notice.kind === 'update' && lifecycle?.kind === 'update') ? (version) => onInstallVersion({ extensionId: manifest.id, version }) : undefined}
            onBrowseReplacement={() => onBrowseReplacement?.(manifest.id)}
          />
        </div>
      </fieldset>
    ) : null}
  </>;
}

/** The nearest box that scrolls: the page is drawn inside different ones on desktop and phone. */
function scrollParent(node: HTMLElement | null): HTMLElement | null {
  for (let at = node?.parentElement ?? null; at; at = at.parentElement) {
    if (/(auto|scroll)/.test(at.ownerDocument.defaultView!.getComputedStyle(at).overflowY)) return at;
  }
  return null;
}

/** 一行:左边名目和一句说明,右边它的控件。 */
function Row({ title, note, testId, children }: { title: ReactNode; note?: ReactNode; testId?: string; children?: ReactNode }) {
  return (
    <div className="mg-row" data-testid={testId}>
      <div className="mg-row-tx">
        <span>{title}</span>
        {note ? <i>{note}</i> : null}
      </div>
      {children}
    </div>
  );
}
