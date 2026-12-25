import { useTranslation } from 'react-i18next'
import { Button } from '../../ui/Button'
import { PaneHeader } from '../../ui/Pane'

/** While conversations are selected, the phone list's header is 取消 · the count · 全选. */
export function PhoneSelectionHeader({ count, onCancel, onSelectAll }: { count: number; onCancel: () => void; onSelectAll: () => void }) {
  const { t } = useTranslation('messaging')
  return (
    <PaneHeader mobile className="gg-batch-header" data-testid="conversation-selection-header">
      <Button variant="ghost" size="lg" onClick={onCancel}>{t('common.cancel')}</Button>
      <h2 className="gg-batch-header-title">{t('chatList.selectedCount', { count })}</h2>
      <Button variant="ghost" size="lg" className="!text-[var(--text-link)]" onClick={onSelectAll}>{t('chatList.selectAll')}</Button>
    </PaneHeader>
  )
}
