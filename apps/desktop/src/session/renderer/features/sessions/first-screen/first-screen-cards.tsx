import { markdownPlainText } from '@/lib/messages/markdownPlainText';
import { AgentIcon } from '@renderer/lib/components/agent-icon';
import { CLISpinner } from '@renderer/lib/components/cliSpinner';
import { RelativeTime } from '@renderer/lib/ui/relative-time';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { cardKey, type FirstScreenCard } from './first-screen-model';
import './first-screen-cards.css';

/** Three equal cards under the title: what was last said in a project of this computer, or what an example produces. */
export function FirstScreenCards({ cards, picking, onPick, phone = false }: {
  cards: readonly FirstScreenCard[];
  /** The card being opened: none can be pressed meanwhile. */
  picking: string | null;
  onPick: (card: FirstScreenCard) => void;
  /** One under another, with the pictures made for a phone's width. */
  phone?: boolean;
}) {
  const { locale, translate } = useSessionMessages();
  return (
    <div className="gg-first-screen" data-testid="first-screen-cards">
      {cards.map((card) => (
        <button key={cardKey(card)} type="button" className="gg-first-screen-card" disabled={picking !== null}
          aria-busy={picking === cardKey(card) || undefined} onClick={() => onPick(card)}>
          <span className="gg-first-screen-picture">
            {'project' in card ? (
              <span className="gg-first-screen-page gg-first-screen-talk">
                <span className="gg-first-screen-ask">{markdownPlainText(card.project.lastPrompt)}</span>
                {card.project.lastReply && <span className="gg-first-screen-reply">{markdownPlainText(card.project.lastReply)}</span>}
              </span>
            ) : <img className="gg-first-screen-page" alt="" src={(phone ? card.example.phonePicture : card.example.picture)[locale]} />}
          </span>
          <span className="gg-first-screen-line">
            {picking === cardKey(card) ? <CLISpinner /> : 'project' in card ? <AgentIcon id={card.project.session.engine === 'codex' ? 'codex' : 'claude'} size={16} /> : (
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5"
                strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={card.example.icon} /></svg>
            )}
            <span className="gg-first-screen-name">{'project' in card ? card.project.name : translate(card.example.name)}</span>
            {'project' in card && <RelativeTime value={card.project.updatedAt} className="gg-first-screen-time" />}
          </span>
        </button>
      ))}
    </div>
  );
}
