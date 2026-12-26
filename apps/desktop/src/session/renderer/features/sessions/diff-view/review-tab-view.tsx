import { observer } from 'mobx-react-lite';
import type { TabContentProps } from '@renderer/features/tabs/core/tab-provider';
import { ChangesPanel } from './changes-panel/changes-panel';
import { LocalBranchesProvider } from './changes-panel/local-branch-provider';

export const TabContent = observer(function ReviewTabContent({ host }: TabContentProps) {
  const reviewTabs = host.resolvedTabs.filter((tab) => tab.kind === 'review');
  if (reviewTabs.length === 0) return null;
  const shown = reviewTabs.some((tab) => tab.isActive);

  return (
    <LocalBranchesProvider shown={shown}>
      <ChangesPanel isVisible={shown} />
    </LocalBranchesProvider>
  );
});
