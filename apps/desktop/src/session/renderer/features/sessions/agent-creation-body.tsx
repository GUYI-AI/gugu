import { useRef, type ReactNode } from 'react';
import { observer } from 'mobx-react-lite';
import { Illustration } from '@/components/ui/Illustration';
import { Button } from '@/components/ui/Button';
import { cn } from '@/lib/cn';
import { focusSessionComposer } from '@renderer/features/sidebar/session-keyboard-nav';
import { translateSessionMessage as t } from '@renderer/localization/locale-store';
import { composerDrafts } from './composer-drafts';
import { sessionComposerDockBandClassName, sessionComposerDockedWidthClassName, sessionComposerChipRowClassName, sessionComposerFrameLiftClassName } from './session-composer-styles';

const FOLDER_STARTERS = ['groupAgent.explainFolder', 'groupAgent.writeProgress', 'groupAgent.summarizeFile'] as const;
const GENERAL_STARTERS = ['groupAgent.research', 'groupAgent.releaseNotes', 'groupAgent.brainstormNames'] as const;

/** What a page draws in place of the title and the starters; 'pending': not known yet, neither is drawn. */
/** `hidden`: the box holds the person's own words or files (a pressed card's words in it do not count). */
export type CreationIntro = { title: string; body: ReactNode; hidden?: boolean } | 'pending';

/** The title and what is under it: the starters, or the first screen's own cards. What is typed hides either. */
function CreationHero({ title, intro, typed, unknown, children }: {
  title?: string;
  intro?: CreationIntro;
  typed: boolean;
  unknown: boolean;
  children: ReactNode;
}) {
  const own = typeof intro === 'object' ? intro : undefined;
  const hidden = own ? Boolean(own.hidden) : typed || unknown;
  return (
    <>
      {title && <h1 className={cn('gg-type-page-title text-balance', intro === 'pending' && 'invisible')}>{own?.title ?? title}</h1>}
      <div data-slot={own ? undefined : 'composer-empty-starters'} aria-hidden={hidden || undefined}
        className={cn('flex justify-center', own ? 'w-full' : 'mt-3 flex-wrap gap-2', hidden && 'invisible')}>
        {own ? own.body : children}
      </div>
    </>
  );
}

/** A single creation surface. The phone carries the title in its back bar; each runtime supplies its pickers and editor. */
export const AgentCreationBody = observer(function AgentCreationBody({
  title, draftKey, hasFolder, prompts, onStarter, intro, notice, controls, children, testId,
}: {
  title?: string;
  draftKey: string;
  /**
   * Whether the new agent gets a folder, as soon as that is known (picked, or the default of the folders already read);
   * undefined: not known yet — the starters wait for it in their own place, ❌ the general ones first (owner: open without a flash).
   */
  hasFolder?: boolean;
  prompts?: readonly string[];
  onStarter?: (prompt: string) => void;
  intro?: CreationIntro;
  notice?: ReactNode;
  controls: ReactNode;
  children?: ReactNode;
  testId: string;
}) {
  const phone = title === undefined;
  const dock = useRef<HTMLDivElement>(null);
  const typed = composerDrafts.get(draftKey).trim().length > 0;
  const starters = prompts ?? (hasFolder ? FOLDER_STARTERS : GENERAL_STARTERS).map((key) => t(key));
  // Unknown yet: the starters wait for the folder, and for whether the page shows the first screen instead.
  const unknown = intro === 'pending' || (!prompts && hasFolder === undefined);
  function fill(prompt: string) {
    composerDrafts.set(draftKey, prompt);
    if (onStarter) onStarter(prompt);
    else if (dock.current) focusSessionComposer(dock.current);
  }
  return (
    <section data-testid={testId} className={cn('flex min-h-0 min-w-0 flex-1 flex-col', phone && 'gg-aw-thread-host gg-aw-create-host')}>
      <div className={cn('flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-4', phone && 'gg-aw-create-room')}>
        <div className={cn('my-auto flex flex-col items-center gap-2 text-center', typeof intro === 'object' && 'w-full')} data-testid={phone ? 'agent-watch-create-hero' : undefined}>
          <Illustration name="new-task" className="mb-0.5" />
          <CreationHero title={title} intro={intro} typed={typed} unknown={unknown}>
            {starters.map((prompt) => (
              <Button key={prompt} variant="secondary" size="sm" className="rounded-[var(--radius-capsule)]"
                data-testid={phone ? 'agent-watch-create-starter' : undefined} onClick={() => fill(prompt)}>{prompt}</Button>
            ))}
          </CreationHero>
        </div>
      </div>
      <div className={phone ? 'gg-aw-create-dock' : sessionComposerDockBandClassName}>
        <div ref={dock} className={sessionComposerDockedWidthClassName} data-testid={`${testId}-composer`}>
          {notice}
          <div className={phone ? 'gg-aw-thread-extras' : sessionComposerChipRowClassName}>{controls}</div>
          {children && <div className={phone ? undefined : sessionComposerFrameLiftClassName}>{children}</div>}
        </div>
      </div>
    </section>
  );
});
