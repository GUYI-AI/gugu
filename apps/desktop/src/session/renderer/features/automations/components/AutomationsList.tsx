import type { Automation } from '@shared/core/automations/automation';
import { AutomationRow } from './AutomationRow';

interface AutomationsListProps {
  automations: Automation[];
  readOnly: boolean;
  onEdit: (automation: Automation) => void;
  onToggleEnabled: (automation: Automation, enabled: boolean) => void;
}

export function AutomationsList({ automations, readOnly, onEdit, onToggleEnabled }: AutomationsListProps) {
  // A row's text starts on the page's own edge (the search box, the machine, the templates); its hover band hangs outside.
  return (
    <div className="-mx-4 space-y-1 py-1">
      {automations.map((automation) => (
        <AutomationRow
          key={automation.id}
          automation={automation}
          readOnly={readOnly}
          onToggleEnabled={(enabled) => onToggleEnabled(automation, enabled)}
          onClick={() => onEdit(automation)}
        />
      ))}
    </div>
  );
}
