import { QueryClientProvider } from '@tanstack/react-query';
import { SettingsGroup, SettingsPage, SettingsRow } from '@/components/settings/SettingsPrimitives';
import { useSettingsDetail } from '@/components/settings/SettingsDetailNavigation';
import { ChevronRight } from '@/lib/icons';
import { useLayoutEffect, useState, type ReactNode } from 'react';
import { UiPortalContainerProvider } from '@gugu/session-ui/react/primitives';
import { InSettingsPanelProvider, PageHeader } from '@renderer/lib/components/page-header';
import { modalStore } from '@renderer/lib/modal/modal-store';
import { queryClient } from '@/lib/replica';
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider';
import { ThemePackSettings } from '@renderer/features/library/themes/themes-library-page';
import { BrowserSettingsCard } from './BrowserSettingsCard';
import InterfaceSettingsCard from './InterfaceSettingsCard';
import KeyboardSettingsCard from './KeyboardSettingsCard';
import NotificationSettingsCard from './NotificationSettingsCard';
import { MachineSettingsCard } from './MachineSettingsCard';
import { ResourceMonitorSettingsPage } from './ResourceMonitorSettingsPage';
import SidebarMetadataSettingsCard from './SidebarMetadataSettingsCard';
import {
  AutoApproveByDefaultRow,
  AutoGenerateSessionNamesRow,
  AutoTrustWorktreesRow,
  IdleCompactionRow,
  PreserveSessionNameCapitalizationRow,
  SessionTitleInstructionsRow,
} from './SessionSettingsRows';
import { SidebarTintRow } from './SidebarTintRow';
import TerminalSettingsCard from './TerminalSettingsCard';
import { terminalShown, useTerminalEnabled } from '../use-terminal-enabled';
import ChatViewCard from './ChatViewCard';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { DeviceSettingsScope } from './DeviceSettingsScope';
import { AuxiliaryModelsGroup } from '@/components/settings/AuxiliaryModelsGroup';
import { SubscriptionsSettingsPage } from '../subscriptions/SubscriptionsSettingsPage';
import { OwnerConnectorsSettings, type PhoneConnectorPresentation } from '@/components/connections/OwnerConnectorsSettings';
import { PromptLibraryView } from '@renderer/features/library/prompts/prompt-library-view';
import { ConnectionRouteBoundary } from '@/components/connections/ConnectionRouteBoundary';
import type { ConnectionRoute } from '@gugu/core/cloud/connectionRouting';

// ---------------------------------------------------------------------------
// Tab page components
// ---------------------------------------------------------------------------

function GeneralSettingsPage() {
  const { translate } = useSessionMessages();
  return (
    <SettingsPage>
      <PageHeader
        title={translate('settings.general')}
      />
      <SettingsGroup>
        <AutoGenerateSessionNamesRow />
        <SessionTitleInstructionsRow />
        <AutoApproveByDefaultRow />
        <AutoTrustWorktreesRow />
        <PreserveSessionNameCapitalizationRow />
        <IdleCompactionRow />
      </SettingsGroup>
      <DeviceSettingsScope>
        <MachineSettingsCard />
      </DeviceSettingsScope>
      <NotificationSettingsCard />
    </SettingsPage>
  );
}

function InterfaceSettingsPage() {
  const { translate } = useSessionMessages();
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  // 「终端」开关关着:终端那张卡不出现(开关在设置 → 通用)。
  const terminalEnabled = terminalShown(useTerminalEnabled());
  if (shortcutsOpen) return <KeyboardShortcutsPage onBack={() => setShortcutsOpen(false)} />;
  return (
    <SettingsPage>
      <PageHeader
        title={translate('settings.interface')}
      />
      {/* 「主题」在这一页最上面(owner 11-26:从「通用」整块挪来;「通用」里的浅色 / 深色 / 跟随系统不动)。 */}
      <ThemePackSettings />
      <SettingsGroup>
        <SidebarTintRow />
      </SettingsGroup>
      <ChatViewCard />
      {terminalEnabled ? <TerminalSettingsCard /> : null}
      <SidebarMetadataSettingsCard />
      <InterfaceSettingsCard />
      {/* 快捷键是这一页的子页(owner 12-13):一进「界面」不再满屏快捷键,设置左栏也不多一行。 */}
      <SettingsGroup>
        <SettingsRow title={translate('settings.keyboardShortcuts')} onClick={() => setShortcutsOpen(true)}
          control={<ChevronRight className="size-4 text-foreground-muted" aria-hidden />} />
      </SettingsGroup>
    </SettingsPage>
  );
}

/** 「界面 → 快捷键」:设置弹窗的子页,标题和返回按钮由弹窗给(与密码、设备动作的子页同一套)。 */
function KeyboardShortcutsPage({ onBack }: { onBack: () => void }) {
  const { translate } = useSessionMessages();
  useSettingsDetail('interface:keyboard-shortcuts', translate('settings.keyboardShortcuts'), onBack);
  return (
    <SettingsPage data-testid="keyboard-shortcuts-page">
      <KeyboardSettingsCard />
    </SettingsPage>
  );
}

function BrowserSettingsPage() {
  const { translate } = useSessionMessages();
  return (
    <SettingsPage>
      <PageHeader
        title={translate('settings.browser')}
      />
      <BrowserSettingsCard />
    </SettingsPage>
  );
}

// ---------------------------------------------------------------------------
// SessionSettingsContent
// ---------------------------------------------------------------------------

/** 设置弹窗里由本页画的那几格(product spec);键与壳的 ActiveSection 同名。 */
export type SessionSettingsSection = 'sessions' | 'prompts' | 'interface' | 'browser' | 'subscriptions' | 'connectors' | 'resource-monitor' | 'auxiliary-models';

/** What a section needs the shell to tell it (connectors: the owner's route and device); other sections need nothing. */
export type SessionSettingsContext = {
  panelNavigation?: boolean;
  connectionRoute?: ConnectionRoute;
  initialConnectorId?: string;
  connectionDeviceId?: string | null;
  phoneConnectorCatalog?: PhoneConnectorPresentation;
  connectOnly?: boolean;
};

function RoutedConnectors(context: SessionSettingsContext) {
  const owner = (route: ConnectionRoute) => <OwnerConnectorsSettings route={route} panelNavigation={context.panelNavigation} initialConnectorId={context.initialConnectorId}
    deviceId={context.connectionDeviceId ?? null} phoneCatalog={context.phoneConnectorCatalog} connectOnly={context.connectOnly} />;
  if (context.connectionRoute) return owner(context.connectionRoute);
  return <ConnectionRouteBoundary owner={owner} legacy={null} />;
}

const SECTION_CONTENT: Record<SessionSettingsSection, (context: SessionSettingsContext) => ReactNode> = {
  sessions: () => <GeneralSettingsPage />,
  prompts: () => <PromptLibraryView />,
  interface: () => <InterfaceSettingsPage />,
  'resource-monitor': () => <ResourceMonitorSettingsPage />,
  browser: () => <BrowserSettingsPage />,
  subscriptions: () => <SubscriptionsSettingsPage />,
  'auxiliary-models': () => <AuxiliaryModelsGroup />,
  connectors: context => <RoutedConnectors {...context} />,
};

/**
 * 壳的设置弹窗直接渲染这几格:壳与本页是同一次构建、同一份模块实例,所以不需要 portal 或交接对象,
 * 只补上它们在本页树里本来就有的几样 —— 同一个 queryClient(设置存取写的就是它的缓存)、本页的文案、
 * 浮层落点(壳给一个在弹窗**里面**的元素:弹窗的焦点圈、点外面关、inert 都按 DOM 包含关系判)。
 * 少补一样,那一格在弹窗里直接渲染失败 —— tests/browser/session-settings-content.test.tsx 逐格渲染钉住。
 * 浏览器的确认框走全局 modalStore,由 SessionModalHost 画(桌面在本页 App 里,手机在壳里);这几格画着的时候让它落进同一个落点。
 */
export function SessionSettingsContent({
  section,
  portalContainer,
  context = {},
}: {
  section: SessionSettingsSection;
  portalContainer: HTMLElement;
  context?: SessionSettingsContext;
}) {
  useLayoutEffect(() => {
    modalStore.setPortalContainer(portalContainer);
    return () => modalStore.setPortalContainer(null);
  }, [portalContainer]);
  return (
    <QueryClientProvider client={queryClient}>
      <SessionLocalizationProvider>
        <UiPortalContainerProvider value={portalContainer}>
          <InSettingsPanelProvider>{SECTION_CONTENT[section](context)}</InSettingsPanelProvider>
        </UiPortalContainerProvider>
      </SessionLocalizationProvider>
    </QueryClientProvider>
  );
}
