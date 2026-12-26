import { type ReactNode } from 'react';
import { ShellTitlebar } from '@renderer/lib/components/titlebar/shell-titlebar';
import { AutomationsBreadcrumb } from './components/AutomationsBreadcrumb';
import { AutomationsView } from './components/AutomationsView';

function AutomationsViewWrapper({
  children,
  automationId: _automationId,
}: {
  children: ReactNode;
  automationId?: string;
  automationDeviceId?: string;
}) {
  return <>{children}</>;
}

function AutomationsTitlebar() {
  return <ShellTitlebar leftSlot={<AutomationsBreadcrumb />} />;
}

function AutomationsMainPanel() {
  return <AutomationsView />;
}

export const automationsView = {
  WrapView: AutomationsViewWrapper,
  toggle: true as const,
  TitlebarSlot: AutomationsTitlebar,
  MainPanel: AutomationsMainPanel,
};
