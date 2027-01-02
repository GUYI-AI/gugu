import { QueryClientProvider } from '@tanstack/react-query';
import { Fragment, useSyncExternalStore, type ReactNode } from 'react';
import { edition } from '@gugu/edition/renderer';
import { AppMenuEvents } from './app/app-menu-events';
import { AuxWindowHost } from './app/aux-window-host';
import { SessionCreateEmbedRoot } from './app/session-create-embed-root';
import { Workspace, WorkspacePageModal } from './app/workspace';
import { AppViewLayer } from './features/apps/app-view-layer';
import { HarnessUpdateNotices } from './features/apps/installed/HarnessUpdateNotices';
import { IntegrationsProvider } from './features/integrations/integrations-provider';
import { WorkspaceLayoutContextProvider } from './lib/layout/layout-provider';
import { WorkspaceViewProvider } from './lib/layout/provider';
import { AuthProvider } from '@/components/AuthProvider';
import { SessionModalHost } from '@/components/SessionModalHost';
import { GithubContextProvider } from './lib/providers/github-context-provider';
import { ThemeProvider } from './lib/providers/theme-provider';
import { TerminalPoolProvider } from './lib/pty/pty-pool-provider';
import { queryClient } from '@/lib/replica';
import { DevicesContext, useDevicesStore } from '@/store/devicesContext';
import { ChatContext } from '@/store/chatStoreContext';
import { ContactsContext, ContactsHandleContext } from '@/store/contactsStoreContexts';
import { useShellStores } from '@/lib/shellStores';
import { useShellDevicesStore } from './lib/remote-sessions/session-directory';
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

const never = () => () => {};

/** This page is its own React root: the shell's providers do not reach it, so it reads what the shell publishes. */
function ShellData({ children }: { children: ReactNode }) {
  // No shell (the page opened on its own): devices read as in a tree without a provider; chat and contacts have no
  // value, and reading them throws.
  const none = useDevicesStore();
  const devices = useShellDevicesStore() ?? none;
  const { chat = null, contacts = null } = useShellStores();
  const contactsValue = useSyncExternalStore(contacts?.subscribe ?? never, () => contacts?.get() ?? null);
  return (
    <DevicesContext.Provider value={devices}>
      <ChatContext.Provider value={chat}>
        <ContactsHandleContext.Provider value={contacts}>
          <ContactsContext.Provider value={contactsValue}>{children}</ContactsContext.Provider>
        </ContactsHandleContext.Provider>
      </ChatContext.Provider>
    </DevicesContext.Provider>
  );
}

function EditionScope({ children }: { children: ReactNode }) {
  // Read at render: an edition's own pages reach this module while the edition is still loading.
  const Scope = edition.shell.PageScope ?? Fragment;
  return <Scope>{children}</Scope>;
}

export function App() {
  return (
    <AuthProvider>
      <ShellData>
        <QueryClientProvider client={queryClient}>
          <EditionScope>
            <AppContent />
          </EditionScope>
        </QueryClientProvider>
      </ShellData>
    </AuthProvider>
  );
}
