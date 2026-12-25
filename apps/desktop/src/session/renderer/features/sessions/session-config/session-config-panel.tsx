import { useState } from 'react';
import { Label } from '@renderer/lib/ui/label';
import { PanelTabs } from '@renderer/lib/ui/panel-tabs';

interface Tab {
  value: string;
  label: string;
  content: React.ReactNode;
}

interface SessionConfigPanelProps {
  tabs: Tab[];
}

export function SessionConfigPanel({ tabs }: SessionConfigPanelProps) {
  const [activeTab, setActiveTab] = useState<string>(tabs[0]?.value ?? '');

  const currentContent = tabs.find((t) => t.value === activeTab)?.content ?? null;

  return (
    <div className="flex flex-col gap-2">
      {/* One tab is no choice: its name reads as the field's label, on the same edge as the others. */}
      {tabs.length === 1 ? <Label>{tabs[0]!.label}</Label> : <PanelTabs
        value={activeTab}
        onChange={setActiveTab}
        tabs={tabs.map(({ value, label }) => ({ value, label }))}
      />}
      <div>{currentContent}</div>
    </div>
  );
}
