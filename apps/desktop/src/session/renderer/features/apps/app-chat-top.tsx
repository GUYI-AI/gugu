import { useTranslation } from 'react-i18next';
import '@/i18n/registerAppsCatalog';
import { PanelToggleIcon } from '@/components/PanelToggleIcon';
import { Search } from '@/lib/icons';
import { searchInChat } from '@renderer/features/global-search/search-session';

/** The row the host draws above the conversation beside an App's page (app-conversation-frame.tsx, #1925): search, and 「展开面板」 while the panel is collapsed. */
export function AppChatTop({ chatId, panelOpen, onExpand }: {
  /** The conversation search looks in; none yet: search waits. */
  chatId: string | null;
  panelOpen: boolean;
  onExpand: () => void;
}) {
  const { t } = useTranslation('apps');
  return (
    <div className="ta-chat-top">
      <div className="ta-chat-actions">
        <button type="button" className="ta-circle" aria-label={t('conversation.search')} title={t('conversation.search')} disabled={!chatId}
          onClick={() => { if (chatId) searchInChat(chatId) }} data-testid="app-conversation-search">
          <Search />
        </button>
        {panelOpen ? null : (
          <button type="button" className="ta-circle" aria-label={t('conversation.expandPanel')} title={t('conversation.expandPanel')} onClick={onExpand}
            data-testid="app-conversation-panel-expand">
            <PanelToggleIcon side="right" open={false} />
          </button>
        )}
      </div>
    </div>
  );
}
