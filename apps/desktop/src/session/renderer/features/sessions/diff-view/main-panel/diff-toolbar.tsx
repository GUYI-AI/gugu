import { AlignJustify } from '@/lib/icons'
import { Columns2 } from '@/lib/icons'
import { observer } from 'mobx-react-lite';
import type { DiffTabResource } from '@renderer/features/sessions/diff-view/stores/diff-tab-resource';
import { useWorkspaceSurface } from '@renderer/features/sessions/session-view-context';
import { MicroLabel } from '@renderer/lib/ui/label';
import { ToggleGroup, ToggleGroupItem } from '@renderer/lib/ui/toggle-group';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@renderer/lib/ui/tooltip';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { panelHeaderBarClass } from '@renderer/lib/ui/panel-header-bar';
import { cn } from '@renderer/utils/utils';

interface DiffToolbarProps {
  tab: DiffTabResource;
}

// The shared toggle's pressed fill is the page's own colour in the light theme: here it is the selected one.
const itemClass = 'data-pressed:bg-row-selected';
// Unpressed segments show the header's own colour: the group's page colour reads darker than it in the dark theme.
const groupClass = 'bg-transparent';

export const DiffToolbar = observer(function DiffToolbar({ tab }: DiffToolbarProps) {
  const { translate } = useSessionMessages();
  const diffView = useWorkspaceSurface().diffView;
  const diffStyle = diffView?.diffStyle;
  const canPreview = tab.renderer.kind === 'text' && tab.renderer.previewKind !== undefined;

  const diffSourceLabel = (() => {
    if (tab.diffGroup === 'staged') return translate('changes.staged');
    if (tab.diffGroup === 'disk') return translate('changes.changed');
    if (tab.diffGroup === 'pr') return translate('diff.sourcePr');
    if (tab.diffGroup === 'git') return translate('diff.sourceGit');
    return undefined;
  })();

  if (!diffView || !diffStyle) return null;

  return (
    <div className={cn(panelHeaderBarClass, 'justify-between gap-2 pl-4')}>
      <div className="flex items-center gap-3">
        {diffSourceLabel && <MicroLabel>{diffSourceLabel}</MicroLabel>}
      </div>
      <div className="flex items-center gap-2">
        {canPreview && (
          <ToggleGroup
            size="sm"
            className={groupClass}
            multiple={false}
            value={[tab.viewMode]}
            onValueChange={([value]) => {
              if (value === 'diff' || value === 'preview') tab.setViewMode(value);
            }}
          >
            <ToggleGroupItem value="diff" className={cn(itemClass, 'text-xs')}>
              {translate('diff.diff')}
            </ToggleGroupItem>
            <ToggleGroupItem value="preview" className={cn(itemClass, 'text-xs')}>
              {translate('diff.preview')}
            </ToggleGroupItem>
          </ToggleGroup>
        )}
        {tab.viewMode === 'diff' && tab.renderer.kind === 'text' && (
          <TooltipProvider><ToggleGroup
            size="sm"
            className={groupClass}
            multiple={false}
            value={[diffStyle]}
            onValueChange={([value]) => {
              if (value) {
                diffView.setDiffStyle(value as 'unified' | 'split');
              }
            }}
          >
            {([['unified', translate('diff.unified'), AlignJustify], ['split', translate('diff.split'), Columns2]] as const).map(([value, label, Icon]) => (
              <Tooltip key={value}>
                <TooltipTrigger render={<ToggleGroupItem value={value} aria-label={label} className={itemClass} />}>
                  <Icon className="h-3.5 w-3.5" />
                </TooltipTrigger>
                <TooltipContent>{label}</TooltipContent>
              </Tooltip>
            ))}
          </ToggleGroup></TooltipProvider>
        )}
      </div>
    </div>
  );
});
