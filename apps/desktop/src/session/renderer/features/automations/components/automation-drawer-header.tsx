import { X } from '@/lib/icons'
import { Button } from '@renderer/lib/ui/button';
import { MicroLabel } from '@renderer/lib/ui/label';
import { DRAWER_SAFE_INSET_RIGHT } from '@renderer/lib/ui/drawer';

export function AutomationDrawerHeader({ title, onClose }: { title: string; onClose: () => void }) {
  return (
    <div
      className="flex flex-row items-center justify-between gap-[var(--spacing-sm)] p-[var(--spacing-lg)]"
      style={{ paddingRight: DRAWER_SAFE_INSET_RIGHT }}
    >
      <MicroLabel>{title}</MicroLabel>
      <Button variant="ghost" size="icon-sm" onClick={onClose} className="-mr-2">
        <X className="size-4" />
      </Button>
    </div>
  );
}
