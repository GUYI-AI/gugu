import { X } from '@/lib/icons';
import { Button } from '@renderer/lib/ui/button';

/**
 * 「计划」 beside the permission selector while the session plans (Orca's plan chip): entered with `/plan`, and its ×
 * leaves plan for the tier the session keeps.
 */
export function PlanModeChip({ label, exitLabel, disabled, onExit }: {
  label: string;
  exitLabel: string;
  disabled?: boolean;
  onExit: () => void;
}) {
  return (
    <Button data-slot="plan-mode-chip" variant="secondary" size="xs" disabled={disabled} aria-label={exitLabel} title={exitLabel} onClick={onExit}>
      {label}
      <X data-icon="inline-end" aria-hidden />
    </Button>
  );
}
