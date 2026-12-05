import { useState } from 'react';
import { MoreHorizontal } from '@/lib/icons';
import { Button } from '@renderer/lib/ui/button';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { DropdownMenu, MenuItem, MenuSeparator } from '../ui/Menu';

export interface RowMoreAction { label: string; onSelect: () => void; danger?: boolean; disabled?: boolean; testId?: string }

/**
 * A settings row's less frequent actions behind •••: the row's end keeps only the one next step (sign in again, review).
 * Dangerous actions come last, under a separator.
 */
export function RowMoreMenu({ actions, testId }: { actions: RowMoreAction[]; testId?: string }) {
  const { translate } = useSessionMessages();
  const [open, setOpen] = useState(false);
  if (!actions.length) return null;
  const plain = actions.filter(action => !action.danger), danger = actions.filter(action => action.danger);
  const item = (action: RowMoreAction) => <MenuItem key={action.label} danger={action.danger} disabled={action.disabled}
    data-testid={action.testId} onClick={() => { setOpen(false); action.onSelect(); }}>{action.label}</MenuItem>;
  return <DropdownMenu.Root open={open} modal={false} onOpenChange={setOpen}>
    <DropdownMenu.Trigger aria-haspopup="menu" data-testid={testId} render={
      <Button className="gg-model-icon-button" size="icon" variant="ghost" aria-label={translate('common.more')} title={translate('common.more')}
        onClick={event => event.stopPropagation()}>
        <MoreHorizontal aria-hidden="true" className="size-4" />
      </Button>} />
    {open && <DropdownMenu.Content side="bottom" align="end" sideOffset={4} zIndex="var(--z-settings-modal)" className="min-w-[168px]">
      {plain.map(item)}
      {plain.length > 0 && danger.length > 0 && <MenuSeparator />}
      {danger.map(item)}
    </DropdownMenu.Content>}
  </DropdownMenu.Root>;
}
