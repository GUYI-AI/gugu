import { type ReactNode } from 'react';
import type { ViewDefinition } from '@renderer/app/view-registry';
import { PageContent, PageLayout } from '@renderer/lib/components/page-layout';
import { ShellTitlebar } from '@renderer/lib/components/titlebar/shell-titlebar';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import RestoreImportPanel from './restore-import-panel';
import type { SessionHistoryViewParams } from './session-history-import-part';

function SessionHistoryMainPanel() {
  const { translate } = useSessionMessages();
  return (
    <PageLayout>
      <PageContent className="flex min-h-0 max-w-3xl flex-col pt-16 pb-12">
        <h2 className="font-display text-2xl leading-8 font-normal text-foreground [-webkit-app-region:drag]">
          {translate('sessionImport.restoreOrImport')}
        </h2>
        <RestoreImportPanel onLeave={() => {}} />
      </PageContent>
    </PageLayout>
  );
}

function SessionHistoryTitlebar() {
  return <ShellTitlebar />;
}

/** Draws nothing: a view's params are typed from its WrapView's props (`WrapParams`), so `useParams('session-history')` knows them. */
function SessionHistoryViewWrapper({ children }: { children: ReactNode } & SessionHistoryViewParams) {
  return <>{children}</>;
}

export const sessionHistoryView = {
  WrapView: SessionHistoryViewWrapper,
  transientParams: ['source', 'status'],
  toggle: true,
  TitlebarSlot: SessionHistoryTitlebar,
  MainPanel: SessionHistoryMainPanel,
} satisfies ViewDefinition<SessionHistoryViewParams>;
