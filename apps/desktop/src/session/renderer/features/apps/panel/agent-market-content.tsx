import { useTranslation } from 'react-i18next';
import { vendorName } from '@/i18n/vendorName';
import { CircleAlert } from '@/lib/icons';
import { AppIcon } from '@renderer/lib/components/app-icon';
import { retryOf } from '@/lib/replica';
import { useManagementAgents } from '@renderer/lib/stores/use-agents';
import { Button } from '@renderer/lib/ui/button';
import { RefreshFailed } from '@/components/ui/RefreshFailed';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { isInstalledAgent } from '@renderer/features/settings/agents-page/agent-order';
import {
  AGENT_MARKET_CATEGORIES, agentMarketCategoryOf, type AgentMarketCategory,
} from '@shared/extensions/catalog';
import { queryScore } from '@shared/extensions/query-score';
import { MarketRow, MarketCategoryBar, MarketList, type MarketCategoryChoice } from './desktop-market-list';
import { ShelfSkeleton } from './app-skeletons';
import { marketAgentDescription } from './market-agent-description';
import { AwaitingNetwork } from '@/components/connection/LinkDown';
import { MarketBotProducts } from '@/components/bots/MarketBots';

export type AgentMarketFilter = 'all' | AgentMarketCategory;

export function AgentMarketContent({
  query, category, onCategoryChange, onOpenAgentDetail,
}: {
  query: string;
  category: AgentMarketFilter;
  onCategoryChange: (category: AgentMarketFilter) => void;
  onOpenAgentDetail: (agentId: string) => void;
}) {
  const { translate, locale } = useSessionMessages();
  const { t: tBots } = useTranslation('messaging');
  const reading = useManagementAgents();
  const data = reading.state === 'value' ? reading.value : null;
  const isPending = reading.state === 'unknown';
  const isError = reading.state === 'error';
  const categoryLabel = (key: AgentMarketCategory) => translate(`apps.agentCategory.${key}`);
  const search = query.trim();
  const agents = data ?? [];
  const rows = agents.map((agent) => ({
    agent,
    group: agentMarketCategoryOf(agent.id),
    description: marketAgentDescription(agent, locale),
  }));
  const choices: MarketCategoryChoice<AgentMarketFilter>[] = [
    { value: 'all', label: translate('apps.marketCategoryAll'), count: rows.length },
    ...AGENT_MARKET_CATEGORIES.filter((key) => rows.some(({ group }) => group === key))
      .map((key) => ({ value: key, label: categoryLabel(key), count: rows.filter(({ group }) => group === key).length })),
  ];
  const activeCategory = choices.some((choice) => choice.value === category) ? category : 'all';
  const matching = rows.filter(({ agent, group, description }) =>
    (activeCategory === 'all' || group === activeCategory) &&
    (!search || queryScore(search, [agent.name, agent.id, agent.publisher, agent.publisher && vendorName(agent.publisher), description].join('\n')))
  );
  const title = search ? translate('apps.searchResults') : activeCategory === 'all'
    ? translate('apps.allAgents') : categoryLabel(activeCategory);
  const agentCard = ({ agent, group, description }: typeof rows[number]) => (
    <MarketRow
      key={agent.id}
      testId={`agent-market-card-${agent.id}`}
      name={agent.name}
      icon={<AppIcon id={agent.id} size={36} />}
      detail={[agent.name, categoryLabel(group), agent.publisher === '开源' ? translate('apps.openSourcePublisher')
        : agent.publisher ? translate('apps.marketPublisher', { name: vendorName(agent.publisher) }) : undefined].filter(Boolean).join(' · ')}
      description={description}
      status={isInstalledAgent(agent) ? translate('apps.installedMark') : undefined}
      onOpen={() => onOpenAgentDetail(agent.id)}
    />
  );

  return (
    <>
      <MarketCategoryBar choices={choices} selected={activeCategory} onChange={onCategoryChange} testIdPrefix="agent-market-chip" />
      {data ? <RefreshFailed reading={reading} /> : null}
      {isError && (
        <div className="mk-status" role="alert">
          <CircleAlert className="size-4 shrink-0" aria-hidden />
          <span>{translate('apps.agentMarketUnavailable')}</span>
          <Button type="button" variant="ghost" size="sm" onClick={retryOf(reading)}>{translate('apps.retry')}</Button>
        </div>
      )}
      {matching.length > 0 ? (
        <MarketList title={activeCategory === 'all' && !search ? tBots('group.bots.localAgents') : title} heading={!!search || activeCategory === 'all'} testId="agent-market-grid">
          {matching.map((item) => agentCard(item))}
        </MarketList>
      ) : isPending ? (
        <div className="mk-sec"><AwaitingNetwork><ShelfSkeleton label={translate('apps.loading')} /></AwaitingNetwork></div>
      ) : !isError ? (
        <div className="mk-empty">{search ? translate('agentsPage.noMatch', { query: search }) : translate('agentsPage.emptyAll')}</div>
      ) : null}
      {/* Bots run elsewhere: they are no device's, and the device's categories do not sort them. */}
      {activeCategory === 'all' ? <MarketBotProducts query={search} /> : null}
    </>
  );
}
