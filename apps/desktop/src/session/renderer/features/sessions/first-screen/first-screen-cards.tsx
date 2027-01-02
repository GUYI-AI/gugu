import { Button } from '@/components/ui/Button';
import { AgentIcon } from '@renderer/lib/components/agent-icon';
import { CLISpinner } from '@renderer/lib/components/cliSpinner';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import type { FirstScreenExample } from './examples';
import { cardKey, type FirstScreenCard } from './first-screen-model';

export function ExampleIcon({ example }: { example: FirstScreenExample }) {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0"><path d={example.icon} /></svg>
  );
}

/** One row under the box, each an icon and a name: a project of this computer to go on with, or an example. */
export function FirstScreenCards({ cards, picking, onPick }: {
  cards: readonly FirstScreenCard[];
  /** The card being opened: none can be pressed meanwhile. */
  picking: string | null;
  onPick: (card: FirstScreenCard) => void;
}) {
  const { translate } = useSessionMessages();
  return (
    <div className="flex max-w-full flex-wrap justify-center gap-2" data-testid="first-screen-cards">
      {cards.map((card) => (
        <Button key={cardKey(card)} variant="secondary" size="sm" className="min-w-0 max-w-full rounded-[var(--radius-capsule)]"
          disabled={picking !== null} aria-busy={picking === cardKey(card) || undefined} onClick={() => onPick(card)}>
          {picking === cardKey(card) ? <CLISpinner /> : 'project' in card
            ? <AgentIcon id={card.project.session.engine === 'codex' ? 'codex' : 'claude'} size={16} />
            : <ExampleIcon example={card.example} />}
          <span className="truncate">{'project' in card ? card.project.name : translate(card.example.name)}</span>
        </Button>
      ))}
    </div>
  );
}
