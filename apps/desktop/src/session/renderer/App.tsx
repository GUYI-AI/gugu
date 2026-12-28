import { QueryClientProvider } from '@tanstack/react-query';
import { useContext, useSyncExternalStore, type ReactNode } from 'react';
import { AppMenuEvents } from './app/app-menu-events';
import { AuxWindowHost } from './app/aux-window-host';
import { SessionCreateEmbedRoot } from './app/session-create-embed-root';
import { Workspace, WorkspacePageModal } from './app/workspace';
import { AppViewLayer } from './features/apps/app-view-layer';
import { HarnessUpdateNotices } from './features/apps/installed/HarnessUpdateNotices';
import { IntegrationsProvider } from './features/integrations/integrations-provider';
import { WorkspaceLayoutContextProvider } from './lib/layout/layout-provider';
import { WorkspaceViewProvider } from './lib/layout/provider';
import { SessionModalHost } from '@/components/SessionModalHost';
import { GithubContextProvider } from './lib/providers/github-context-provider';
import { ThemeProvider } from './lib/providers/theme-provider';
import { TerminalPoolProvider } from './lib/pty/pty-pool-provider';
import { queryClient } from '@/lib/replica';
import { ContactsContext, ContactsHandleContext } from '@/store/contactsContext';
import { DevicesContext, useDevicesStore } from '@/store/devicesContext';
import { useShellContactsStore, useShellDevicesStore } from './lib/remote-sessions/session-directory';
import { getEmbedView, subscribeEmbedView } from './lib/stores/embed-view';
import { RightSidebarProvider } from './lib/ui/right-sidebar';
import { TooltipProvider } from './lib/ui/tooltip';

function AppContent() {
  // The session-create embed bypasses the Workspace entirely — it's a lightweight root the host (gugu MainLayout)
  // reactively switches to on the SAME persistent instance the session page uses (see lib/stores/embed-view.ts for
  // why it must stay one instance). A standalone session page never calls __EMDASH_SET_EMBED_VIEW__, so this stays
  // 'workspace'.
  const embedView = useSyncExternalStore(subscribeEmbedView, getEmbedView);

  const renderContent = () => {
    if (embedView === 'session-create') {
      return <SessionCreateEmbedRoot />;
    }
    return <Workspace />;
  };

  return (
    <TooltipProvider delay={300}>
      <WorkspaceLayoutContextProvider>
        <TerminalPoolProvider>
          <GithubContextProvider>
            <IntegrationsProvider>
              <WorkspaceViewProvider>
                <AppMenuEvents />
                <RightSidebarProvider>
                  <ThemeProvider>
                    <SessionModalHost />
                    <HarnessUpdateNotices />
                    <AppViewLayer />
                    <AuxWindowHost />
                    {renderContent()}
                    <WorkspacePageModal />
                  </ThemeProvider>
                </RightSidebarProvider>
              </WorkspaceViewProvider>
            </IntegrationsProvider>
          </GithubContextProvider>
        </TerminalPoolProvider>
      </WorkspaceLayoutContextProvider>
    </TooltipProvider>
  );
}

/** This page is its own React root: the shell's DevicesProvider and ContactsProvider do not reach it. */
function ShellStores({ children }: { children: ReactNode }) {
  // No shell (the page opened on its own): what a tree without a provider reads.
  const noDevices = useDevicesStore();
  const noContacts = useContext(ContactsHandleContext);
  const contacts = useShellContactsStore() ?? noContacts;
  return (
    <DevicesContext.Provider value={useShellDevicesStore() ?? noDevices}>
      <ContactsHandleContext.Provider value={contacts}>
        <ContactsContext.Provider value={useSyncExternalStore(contacts.subscribe, contacts.get)}>{children}</ContactsContext.Provider>
      </ContactsHandleContext.Provider>
    </DevicesContext.Provider>
  );
}

export function App() {
  return (
    <ShellStores>
      <QueryClientProvider client={queryClient}>
        <AppContent />
      </QueryClientProvider>
    </ShellStores>
  );
}
