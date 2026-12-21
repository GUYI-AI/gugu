import { useRef, type ReactNode } from 'react';
import { observer } from 'mobx-react-lite';
import { Illustration } from '@/components/ui/Illustration';
import { Button } from '@/components/ui/Button';
import { cn } from '@/lib/cn';
import { focusSessionComposer } from '@renderer/features/sidebar/session-keyboard-nav';
import { translateSessionMessage as t } from '@renderer/localization/locale-store';
import { composerDrafts } from './composer-drafts';
import { sessionComposerDockBandClassName, sessionComposerDockedWidthClassName, sessionComposerFrameLiftClassName, sessionComposerTrayClassName } from './session-composer-styles';

const FOLDER_STARTERS = ['groupAgent.explainFolder', 'groupAgent.fixTest', 'groupAgent.summarizeFile'] as const;
const GENERAL_STARTERS = ['groupAgent.research', 'groupAgent.releaseNotes', 'groupAgent.brainstormNames'] as const;

/** A single creation surface. The phone carries the title in its back bar; each runtime supplies its pickers and editor. */
export const AgentCreationBody = observer(function AgentCreationBody({
  title, hint, draftKey, hasFolder, prompts, onStarter, groupName, notice, controls, children, testId,
}: {
  title?: string;
  hint: string;
  draftKey: string;
  /**
   * Whether the new agent gets a folder, as soon as that is known (picked, or the default of the folders already read);
   * undefined: not known yet — the starters wait for it in their own place, ❌ the general ones first (owner: open without a flash).
   */
  hasFolder?: boolean;
  prompts?: readonly string[];
  onStarter?: (prompt: string) => void;
  groupName?: string;
  notice?: ReactNode;
  controls: ReactNode;
  children?: ReactNode;
  testId: string;
}) {
  const phone = title === undefined;
  const dock = useRef<HTMLDivElement>(null);
  const typed = composerDrafts.get(draftKey).trim().length > 0;
  const starters = prompts ?? (hasFolder ? FOLDER_STARTERS : GENERAL_STARTERS).map((key) => t(key));
  const hidden = typed || (!prompts && hasFolder === undefined);
  function fill(prompt: string) {
    composerDrafts.set(draftKey, prompt);
    if (onStarter) onStarter(prompt);
    else if (dock.current) focusSessionComposer(dock.current);
  }
  return (
    <section data-testid={testId} className={cn('flex min-h-0 min-w-0 flex-1 flex-col', phone && 'gg-aw-thread-host gg-aw-create-host')}>
      <div className={cn('flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-4', phone && 'gg-aw-create-room')}>
        <div className="my-auto flex flex-col items-center gap-2 text-center" data-testid={phone ? 'agent-watch-create-hero' : undefined}>
          <Illustration name="new-task" className="w-[112px]" />
          {title && <h1 className="gg-type-page-title mt-3 text-balance">{title}</h1>}
          <p className="m-0 text-balance text-[length:var(--font-body)] text-[var(--text-secondary)]">{hint}</p>
          <div data-slot="composer-empty-starters" className={cn('mt-3 flex flex-wrap justify-center gap-2', hidden && 'invisible')} aria-hidden={hidden || undefined}>
            {starters.map((prompt) => (
              <Button key={prompt} variant="secondary" size="sm" className="rounded-[var(--radius-capsule)]"
                data-testid={phone ? 'agent-watch-create-starter' : undefined} onClick={() => fill(prompt)}>{prompt}</Button>
            ))}
          </div>
        </div>
      </div>
      <div className={phone ? 'gg-aw-create-dock' : sessionComposerDockBandClassName}>
        <div ref={dock} className={sessionComposerDockedWidthClassName} data-testid={`${testId}-composer`}>
          {notice}
          {groupName && <div className="flex items-center gap-2 px-2 py-1 text-[length:var(--font-body)]" data-testid="phone-group-agent-destination">
            <span className="shrink-0 text-[var(--text-secondary)]">{t('groupAgent.postTo')}</span>
            <span className="truncate">{groupName}</span>
          </div>}
          <div className={phone ? 'gg-aw-thread-extras' : sessionComposerTrayClassName}>{controls}</div>
          {children && <div className={phone ? undefined : sessionComposerFrameLiftClassName}>{children}</div>}
        </div>
      </div>
    </section>
  );
});
