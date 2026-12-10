import { observer } from 'mobx-react-lite';
import { Illustration } from '@/components/ui/Illustration';
import { Button } from '@/components/ui/Button';
import { cn } from '@/lib/cn';
import { composerDrafts } from './composer-drafts';

const FOLDER_STARTERS = ['groupAgent.explainFolder', 'groupAgent.fixTest', 'groupAgent.summarizeFile'] as const;
const GENERAL_STARTERS = ['groupAgent.research', 'groupAgent.releaseNotes', 'groupAgent.brainstormNames'] as const;

/** The starters of a new Agent's empty state, on the desktop and the phone alike: with a folder chosen, ones about it. */
export function starterKeys(folderChosen: boolean) {
  return folderChosen ? FOLDER_STARTERS : GENERAL_STARTERS;
}

/**
 * The empty state above a create composer: one ink illustration, a page title, one line of hint, and starters that
 * put a sentence into the composer below (never send it). Shared by the new-agent page, agent creation in a group and the phone's New agent page.
 * Starters hide once the composer has text, so they do not compete with what the person wrote. The phone's New agent
 * page passes no title: its header already says it.
 */
export const ComposerEmptyHero = observer(function ComposerEmptyHero({
  title,
  hint,
  starters,
  draftKey,
  onStarter,
  testId,
  starterTestId,
}: {
  title?: string;
  hint: string;
  starters: readonly { label: string; prompt: string }[];
  draftKey: string;
  onStarter?: (prompt: string) => void;
  testId?: string;
  starterTestId?: string;
}) {
  const typed = composerDrafts.get(draftKey).trim().length > 0;
  return (
    <div className="flex flex-col items-center gap-2 text-center" data-testid={testId}>
      <Illustration name="new-task" className="w-[112px]" />
      {/* `.gg-type-page-title` 是 20/28/600 的页面标题,别再写一遍字号。 */}
      {title && <h1 className="gg-type-page-title mt-3 text-balance">{title}</h1>}
      <p className="m-0 text-balance text-[length:var(--font-body)] text-[var(--text-secondary)]">{hint}</p>
      <div data-slot="composer-empty-starters" className={cn('mt-3 flex flex-wrap justify-center gap-2', typed && 'invisible')} aria-hidden={typed || undefined}>
        {starters.map(({ label, prompt }) => (
          <Button key={label} variant="secondary" size="sm" className="rounded-[var(--radius-capsule)]" data-testid={starterTestId}
            onClick={() => { composerDrafts.set(draftKey, prompt); onStarter?.(prompt); }}>
            {label}
          </Button>
        ))}
      </div>
    </div>
  );
});
