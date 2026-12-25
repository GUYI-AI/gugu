import { useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { AVATAR_PALETTE, avatarColorIndex } from '@gugu/core/shared/ui/avatarPalette.mjs';
import { compareByRecentActivity } from '@gugu/core/shared/ui/chatModels';
import { scrollingAncestor } from '@gugu/session-ui/react/growing-list';
import { Avatar } from '@/components/Avatar';
import { ExpertAvatar } from '@/components/ExpertAvatar';
import { SegmentedTabs } from '@/components/ui/SegmentedTabs';
import { useAgentActivityMs } from '@/hooks/useAgentActivityMs';
import { useAgentDisplayStatuses } from '@/hooks/useAgentDisplayStatus';
import { copyTextWithFeedback } from '@/lib/copyTextWithFeedback';
import { expertFace } from '@/lib/expertFace';
import type { Expert, ExpertCatalog } from '@/lib/experts';
import { ArrowRight, BookOpen, Check, X } from '@/lib/icons';
import { readIdentityDirectoryBridge, type IdentityDirectorySnapshot } from '@/lib/identityDirectoryBridge';
import { ownedAgents } from '@/lib/ownedAgents';
import { useReplica, valueOf } from '@/lib/replica';
import { hasMarket, openAppsLocation } from '@renderer/features/apps/apps-location';
import { useSkillLibrary } from '@renderer/features/apps/installed/use-skill-library';
import { skillFace } from '@renderer/features/apps/skill-market/skill-market';
import { SkillFace } from '@renderer/features/apps/skill-market/SkillMarket';
import { Button } from '@renderer/lib/ui/button';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { forgePrompt, type ForgeSkill } from './expert-forge-prompt';
import './expert-forge.css';
import { GlassBeads, MAX_BEADS, type Bead } from './glass-beads';
import { useFitInScroller } from './use-fit-in-scroller';

type Shelf = 'agents' | 'skills' | 'experts';
/** What is being forged. The page above keeps it, so a trip to the skill market and back loses nothing. */
export type Forging = { shelf: Shelf; picked: readonly string[]; goal: string };
export const newForging = (start?: Expert): Forging => ({ shelf: 'agents', picked: start ? [`expert:${start.id}`] : [], goal: '' });

/** Something an expert can be made from: `icon` in the list, `face` inside its bead, `colors` the bead's shaded and lit side. */
type Material = {
  key: string; name: string; detail: string; off?: boolean; icon: ReactNode; face: ReactNode; colors: readonly [string, string];
} & ({ expert: Expert } | { skill: ForgeSkill } | { agent: string });

const paletteOf = (id: string): [string, string] => {
  const { light } = AVATAR_PALETTE[avatarColorIndex(id)]!;
  return [light.background, light.body];
};
/** A disc colour's shaded side. */
const shaded = (hex: string) => `#${[1, 3, 5].map((start) => Math.round(parseInt(hex.slice(start, start + 2), 16) * 0.66).toString(16).padStart(2, '0')).join('')}`;

const NONE: readonly string[] = [];
const NOBODY: IdentityDirectorySnapshot = {};
const noSubscribe = () => () => {};
/**
 * My agents, the most recently used first. The session page is outside the chat page's providers: there `useOwnedAgents`
 * and `useChatStore` answer with nothing, so the names come over the identity bridge.
 */
function useMyAgents() {
  const directory = readIdentityDirectoryBridge();
  const identitiesById = useSyncExternalStore(directory?.subscribe ?? noSubscribe, () => directory?.getSnapshot() ?? NOBODY);
  const read = valueOf(useReplica(ownedAgents, []));
  const ids = read ?? NONE;
  const activityMs = useAgentActivityMs(ids, identitiesById);
  const agents = useMemo(() => ids.flatMap((id) => identitiesById[id] ?? [])
    .sort((a, b) => compareByRecentActivity({ id: a.id, activityMs: activityMs(a.id) }, { id: b.id, activityMs: activityMs(b.id) })), [ids, identitiesById, activityMs]);
  return { agents, none: read?.length === 0 };
}

/**
 * The forge (「自定义专家」): pick agents, skills and experts on the left, a tab each (a search looks through all three); the
 * right is the prompt that makes an expert of them, as it will be copied. Nothing runs here: the person pastes it to
 * whichever agent they like, and that agent asks the others, writes the expert and saves it (expert_save).
 */
export function ExpertForge({ catalog, forging, query, onForge }: {
  catalog: ExpertCatalog;
  forging: Forging;
  query: string;
  onForge: (next: Forging | null) => void;
}) {
  const { shelf, picked, goal } = forging;
  const { translate } = useSessionMessages();
  const { agents, none: noAgents } = useMyAgents();
  const statuses = useAgentDisplayStatuses(useMemo(() => agents.map((agent) => agent.id), [agents]));
  const skills = valueOf(useSkillLibrary().list);
  const [copied, setCopied] = useState<string | null>(null);

  const sections = useMemo((): { shelf: Shelf; title: string; materials: Material[] }[] => [
    {
      shelf: 'agents', title: translate('forge.agents'),
      materials: agents.map((agent) => {
        const off = statuses[agent.id] === 'offline';
        return {
          key: `agent:${agent.id}`, agent: agent.id, name: agent.display_name, detail: off ? translate('forge.offline') : '', off, colors: paletteOf(agent.id),
          icon: <Avatar name={agent.display_name} avatarUrl={agent.avatar} seed={agent.id} isAgent size={36} />,
          face: <Avatar name={agent.display_name} avatarUrl={agent.avatar} seed={agent.id} isAgent size={52} />,
        };
      }),
    },
    {
      shelf: 'skills', title: translate('forge.skills'),
      materials: (skills ?? []).filter((skill) => skill.enabled).map((skill) => ({
        key: `skill:${skill.id}`, skill: { name: skill.name, at: skill.source.kind === 'market' ? `${skill.dir}, https://skills.sh/${skill.source.id}` : skill.dir }, name: skill.name, detail: skill.description, colors: paletteOf(skill.name),
        // One from the market keeps the face it has there.
        icon: skill.source.kind === 'market' ? <SkillFace skill={{ name: skill.name, source: skill.source.repo }} />
          : <span className="mk-forge-skill" style={{ background: paletteOf(skill.name)[0] }}><BookOpen className="size-4" aria-hidden /></span>,
        face: skill.source.kind === 'market' ? <img src={skillFace(skill.source.repo)} alt="" draggable={false} className="size-full" />
          : <BookOpen className="mk-forge-skill-mark" aria-hidden />,
      })),
    },
    {
      shelf: 'experts', title: translate('expert.tabExperts'),
      materials: catalog.experts.filter((expert) => expert.kind === 'expert').sort((a, b) => Number(b.mine) - Number(a.mine)).map((expert) => {
        const market = expert.avatar ? null : expertFace(expert.slug);
        return {
          key: `expert:${expert.id}`, expert, name: expert.name, detail: expert.profession,
          colors: market ? [shaded(market.color), market.color] : paletteOf(expert.id),
          icon: <ExpertAvatar expert={expert} size={36} />,
          face: market ? <img src={market.picture} alt="" draggable={false} className="size-full" /> : <ExpertAvatar expert={expert} size={52} />,
        };
      }),
    },
  ], [agents, statuses, skills, catalog, translate]);

  const byKey = useMemo(() => new Map(sections.flatMap((section) => section.materials).map((material) => [material.key, material])), [sections]);
  const chosen = picked.flatMap((key) => byKey.get(key) ?? []);
  const text = forgePrompt(translate, {
    goal,
    experts: chosen.flatMap((material) => 'expert' in material ? [material.expert] : []),
    skills: chosen.flatMap((material) => 'skill' in material ? [material.skill] : []),
    agents: chosen.flatMap((material) => 'agent' in material ? [{ id: material.agent, name: material.name }] : []),
  });
  // Until the prompt changes: what is on the clipboard is what is shown.
  const done = copied === text;
  const full = chosen.length >= MAX_BEADS;
  const toggle = (key: string) => onForge({ ...forging, picked: picked.includes(key) ? picked.filter((other) => other !== key) : [...picked, key] });
  const words = query.trim().toLowerCase();
  const shown = !words ? sections.filter((section) => section.shelf === shelf) : sections
    .map((section) => ({ ...section, materials: section.materials.filter((material) => `${material.name} ${material.detail}`.toLowerCase().includes(words)) }))
    .filter((section) => section.materials.length);
  const skillsRead = skills !== undefined;
  const beads: Bead[] = chosen.map((material) => ({ key: material.key, label: material.name, colors: material.colors, face: material.face }));

  const page = useRef<HTMLElement>(null);
  useFitInScroller(() => page.current, () => scrollingAncestor(page.current), true);
  return (
    <div className="mk-browse-pair pb-14" data-browsing="" data-forging="" data-testid="expert-forge">
      <div className="min-w-0">
        {!words && (
          <div className="mb-3">
            <SegmentedTabs ariaLabel={translate('forge.open')} value={shelf} onChange={(next) => onForge({ ...forging, shelf: next })}
              items={sections.map((section) => ({ value: section.shelf, label: section.title, testId: `expert-forge-shelf-${section.shelf}` }))} />
          </div>
        )}
        {shown.map((section) => (
          <section key={section.shelf} className="mb-3">
            {words && <h4 className="mk-rail-title">{section.title}</h4>}
            <ul className="mk-market-list" aria-label={section.title}>
              {section.materials.map((material) => {
                const on = picked.includes(material.key);
                return (
                  <li key={material.key} className="gg-row mk-market-row" data-selected={on || undefined}>
                    <button type="button" className="mk-market-open" aria-pressed={on} disabled={!on && (material.off || full)}
                      data-testid={`expert-forge-material-${material.key}`} onClick={() => toggle(material.key)}>
                      {material.icon}
                      <span className="mk-market-copy">
                        <span className="truncate font-semibold" title={material.name}>{material.name}</span>
                        {material.detail && <span className="mk-market-sub truncate" title={material.detail}>{material.detail}</span>}
                      </span>
                      <span className="mk-forge-check" aria-hidden>{on && <Check className="size-3" />}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
        {!words && shelf === 'agents' && noAgents && <div className="mk-forge-more">{translate('forge.noAgents')}</div>}
        {!words && shelf === 'skills' && skillsRead && (
          <div className="mk-forge-more">
            {!shown[0]?.materials.length && <span>{translate('forge.noSkills')}</span>}
            {hasMarket('skills') && <Button type="button" variant="ghost" size="sm" data-testid="expert-forge-skill-market" onClick={() => openAppsLocation({ tab: 'skills' })}>
              {translate('forge.skillMarket')}<ArrowRight className="size-3.5" aria-hidden />
            </Button>}
          </div>
        )}
        {!shown.length && words && <div className="mk-empty">{translate('expert.noResults', { query: query.trim() })}</div>}
      </div>
      <aside ref={page} className="mk-forge-page" data-testid="expert-forge-page">
        <button type="button" className="absolute right-3 top-3 z-[1] rounded p-1 text-[var(--foreground-muted)] hover:bg-[var(--mk-field)]" aria-label={translate('common.close')} onClick={() => onForge(null)}>
          <X className="size-4" aria-hidden />
        </button>
        <div className="min-h-0 flex-1 overflow-auto">
          <GlassBeads beads={beads} melted={done} onRemove={toggle} />
          <pre className="mk-forge-prompt" data-testid="expert-forge-prompt">{text}</pre>
        </div>
        <form className="mk-forge-compose" onSubmit={(event) => { event.preventDefault(); void copyTextWithFeedback(text).then(() => setCopied(text), () => {}); }}>
          <input value={goal} onChange={(event) => onForge({ ...forging, goal: event.target.value })} placeholder={translate('forge.goal')} aria-label={translate('forge.goal')} data-testid="expert-forge-goal" />
          <Button type="submit" className="h-9 px-4" disabled={!chosen.length && !goal.trim()} data-testid="expert-forge-copy">
            {done && <Check aria-hidden />}{translate(done ? 'forge.copied' : 'forge.copy')}
          </Button>
        </form>
        <p className="mk-forge-next">{translate('forge.next')}</p>
      </aside>
    </div>
  );
}
