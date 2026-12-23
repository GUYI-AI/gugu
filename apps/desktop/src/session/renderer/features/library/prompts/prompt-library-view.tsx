import { EyeOff, Pencil, RotateCcw, type IconComponent } from '@/lib/icons';
import { Button } from '@renderer/lib/ui/button';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { cn } from '@renderer/utils/utils';
import { APP_PROMPT_ACTIONS } from '@shared/prompt-library';
import type { InstalledApps } from '@renderer/features/apps/installed-apps';
import { usePromptLibraryActions, type AppPromptRow, type PromptLibraryActions } from './use-prompt-library-actions';

type PromptListItem = { title: string; prompt: string } | AppPromptRow;

type RowAction = { icon: IconComponent; label: string; word?: string; onClick: () => void };

function PromptRow({
  item,
  disabled,
  tag,
  onEdit,
  actions,
  actionsShown = false,
}: {
  item: PromptListItem;
  disabled: boolean;
  /** 「已修改」/「已隐藏」 on an App's prompt; a hidden one is drawn muted. */
  tag?: string;
  /** Absent: the row's text opens nothing (a hidden App prompt). */
  onEdit?: () => void;
  actions: RowAction[];
  /** On a settings page the actions are there to be found, not on hover. */
  actionsShown?: boolean;
}) {
  return (
    <div className="flex w-full">
      <button
        type="button"
        className="min-w-0 flex-1 text-left"
        onClick={onEdit}
        disabled={disabled || !onEdit}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span className={cn('text-md truncate', 'state' in item && item.state === 'hidden' ? 'text-foreground-muted' : 'text-foreground')}>{item.title}</span>
          {tag && <span className="shrink-0 rounded border border-border px-1 text-xs text-foreground-muted">{tag}</span>}
        </div>
        <div className="mt-1 line-clamp-1 text-xs leading-relaxed text-foreground-muted">
          {item.prompt}
        </div>
      </button>
      <div className={cn('flex shrink-0 items-center gap-1', !actionsShown && 'opacity-100 sm:opacity-0 sm:transition-opacity sm:group-kbd-focus:opacity-100 sm:group-hover:opacity-100')}>
        {actions.map(({ icon: Icon, label, word, onClick }) => actionsShown ? (
          <Button key={label} variant="outline" size="sm" onClick={onClick} disabled={disabled} aria-label={label}>{word ?? label}</Button>
        ) : (
          <Button key={label} variant="ghost" size="icon-xs" onClick={onClick} disabled={disabled} aria-label={label} title={label}>
            <Icon />
          </Button>
        ))}
      </div>
    </div>
  );
}

/** An App's prompt: edit the person's own version, hide it, or go back to the App's. */
function AppPromptBody({ prompt, actions, disabled, actionsShown }: { prompt: AppPromptRow; actions: PromptLibraryActions; disabled: boolean; actionsShown?: boolean }) {
  const { translate } = useSessionMessages();
  const offered = APP_PROMPT_ACTIONS[prompt.state];
  const all = {
    edit: { icon: Pencil, label: translate('prompts.editLabel', { title: prompt.title }), word: translate('apps.manageEdit'), onClick: () => actions.editAppPrompt(prompt) },
    hide: { icon: EyeOff, label: translate('prompts.hide'), word: translate('prompts.hide'), onClick: () => actions.hideAppPrompt(prompt) },
    restore: { icon: RotateCcw, label: translate('prompts.restore'), word: translate('prompts.restore'), onClick: () => actions.restoreAppPrompt(prompt) },
  };
  return (
    <PromptRow item={prompt} disabled={disabled} tag={prompt.state === 'modified' ? translate('prompts.modified') : prompt.state === 'hidden' ? translate('prompts.hidden') : undefined}
        onEdit={offered.includes('edit') ? all.edit.onClick : undefined} actions={offered.map((action) => all[action])} actionsShown={actionsShown} />
  );
}

/** One App's prompts, on its settings page. Same data and writes as the skills Installed page (InstalledSkills). */
export function AppPromptsSection({ extensionId: appId, store }: { extensionId: string; store: Pick<InstalledApps, 'appPrompts'> }) {
  const actions = usePromptLibraryActions(store);
  return <>{(actions.appPrompts ?? []).filter((prompt) => prompt.key.startsWith(`${appId}/`)).map((prompt) => <div className="mg-row" key={prompt.key}><AppPromptBody prompt={prompt} actions={actions} disabled={actions.isBusy} actionsShown /></div>)}</>;
}
