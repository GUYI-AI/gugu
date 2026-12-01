import { ExtensionSharedSlot } from '@renderer/features/extensions/extension-shared-slot';

/** The App's main page itself (`tabId` "dock"): alone, or as the panel beside its conversation (AppConversationFrame). */
export function AppPagePlace({ tabKind }: { tabKind: string }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="app-page-anchor" data-app-page-anchor="">
      <ExtensionSharedSlot tabKind={tabKind} tabId="dock" />
    </div>
  );
}
