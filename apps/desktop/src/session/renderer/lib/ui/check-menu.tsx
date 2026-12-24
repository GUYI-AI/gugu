/**
 * @@@check-menu - A list to choose several from, in a popup that is not a Base UI menu (it ends in a button, or a row
 * carries more than a label): the menu's surface, its rows with the box in front, and a pinned footer that says what is
 * chosen beside a small button. ❌ A row layout or footer of one's own next to these.
 */
import type { ReactNode } from 'react';
import { menuRowClassName, menuRowLabelClassName, pinnedMenuFooterClassName } from '@/components/ui/Menu';
import { Checkbox } from '@renderer/lib/ui/checkbox';
import { cn } from '@renderer/utils/utils';

const caption = 'text-[length:var(--font-caption)] text-[var(--menu-icon)]';

export function CheckMenuRow({ name, label = name, note, trailing, checked, indeterminate, disabled, onCheckedChange, testId }: {
  /** What the box is called: the row's words, without what stands behind them. */
  name: string;
  label?: ReactNode;
  /** A second line under the label. */
  note?: ReactNode;
  /** What stands behind the label, in a word. */
  trailing?: ReactNode;
  checked: boolean;
  indeterminate?: boolean;
  disabled?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  testId?: string;
}) {
  return (
    <label data-disabled={disabled ? '' : undefined}
      className={cn(menuRowClassName, !disabled && 'hover:bg-[var(--menu-item-hover)] has-[:focus-visible:not([data-pointer-focus])]:bg-[var(--menu-item-hover)]')}>
      {/* The box sits in the rows' 20px icon slot, so labels line up with a neighbouring row that has an icon. */}
      <span className="flex w-5 shrink-0 justify-center">
        <Checkbox checked={checked} indeterminate={indeterminate} disabled={disabled} aria-label={name}
          data-testid={testId} onCheckedChange={onCheckedChange} />
      </span>
      <span className={menuRowLabelClassName}>
        <span className="block truncate" title={name}>{label}</span>
        {note && <span className={`block truncate ${caption}`}>{note}</span>}
      </span>
      {trailing && <span className={`shrink-0 ${caption}`}>{trailing}</span>}
    </label>
  );
}

/** Pinned under the rows: `summary` on one side, the button (or buttons) on the other. */
export function CheckMenuFooter({ summary, children }: { summary?: ReactNode; children: ReactNode }) {
  return (
    <div className={cn('static flex shrink-0 items-center gap-2', pinnedMenuFooterClassName)}>
      <span className={`flex min-w-0 flex-1 items-center gap-2 px-2 ${caption}`} role="status">{summary}</span>
      {children}
    </div>
  );
}
