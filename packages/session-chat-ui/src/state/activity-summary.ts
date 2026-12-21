import type { ChatTranslator } from '../localization';
import type { ActivityActor, AgentActivityGroup } from './agent-activity';

type ActivitySummaryPart = string | ActivityActor;
const distinct = (actors: readonly ActivityActor[]) => [...new Map(actors.map(actor => [actor.id, actor])).values()];

/** A compact action sentence, with independent real navigation targets rather than quoted message text. */
export function activitySummary(group: AgentActivityGroup, t: ChatTranslator, nameLimit = 2): ActivitySummaryPart[] {
  const received = group.events.filter(event => event.direction === 'received');
  const sent = group.events.filter(event => event.direction === 'sent');
  const pending = group.events.filter(event => event.direction === 'sending');
  const from = distinct(received.flatMap(event => event.actors));
  const to = distinct(sent.flatMap(event => event.actors));
  const groups = distinct(sent.flatMap(event => event.group ? [event.group] : []));
  const count = [...received, ...sent].reduce((sum, event) => sum + event.count, 0);
  const tokens: Record<string, ActivitySummaryPart[]> = {};
  const people = (key: string, actors: ActivityActor[], kind: 'agent' | 'group' | 'mixed' = 'agent') => {
    const names = actors.slice(0, nameLimit).flatMap((actor, index) => index ? [t('transcript.activitySeparator'), actor] : [actor]);
    // An unbound session can be another address of an already named agent. Keep the
    // message count, but do not claim a distinct person count before the host knows its owner.
    if (actors.length > nameLimit) names.push(t(kind === 'group' ? 'transcript.activityMoreGroups'
      : kind === 'mixed' || actors.some(actor => actor.id.startsWith('session:'))
        ? 'transcript.activityMoreDestinations' : 'transcript.activityMore', { count: actors.length }));
    tokens[key] = names;
    return `{${key}}`;
  };
  let text: string;
  if (!count) text = t('transcript.activitySending', { names: people('names', distinct(pending.flatMap(event => event.group ? [event.group] : event.actors))) });
  else if (!sent.length) text = t(count === 1 ? 'transcript.activityReceivedOne' : 'transcript.activityReceived', { names: people('names', from), count });
  else if (!received.length && sent.every(event => event.toViewer)) text = t('transcript.activityReplyToYou', { names: people('names', groups, 'group') });
  else if (!received.length && groups.length && sent.every(event => event.group)) {
    text = t(count === 1 ? 'transcript.activityGroupSentOne' : 'transcript.activityGroupSent', { names: people('names', groups, 'group'), count });
  } else if (!received.length && !groups.length) text = t(count === 1 ? 'transcript.activitySentOne' : 'transcript.activitySent', { names: people('names', to), count });
  else {
    const direct = sent.filter(event => !event.group).flatMap(event => event.actors);
    text = t('transcript.activityExchanged', { names: people('names', distinct([...groups, ...direct, ...from]), groups.length ? 'mixed' : 'agent'), count });
  }
  return text.split(/(\{names\})/).flatMap(part => part === '{names}' ? tokens.names : [part]);
}

export const activitySummaryText = (parts: readonly ActivitySummaryPart[]) => parts.map(part => typeof part === 'string' ? part : part.name).join('');

export function activitySpaces(group: AgentActivityGroup) {
  const spaces = new Map<string, { space: ActivityActor; rows: { sent: boolean; text: string; target: ActivityActor['target'] }[] }>();
  for (const event of group.events) {
    if (event.direction === 'sending') continue;
    const entries = event.messages ?? (event.group ? [event.group] : event.actors).map(space => ({ space, text: '' }));
    for (const { space, text } of entries) {
      const key = space.target.kind === 'chat' ? 'chat:' + space.target.chatId : space.id;
      let entry = spaces.get(key);
      if (!entry) spaces.set(key, entry = { space, rows: [] });
      entry.rows.push({ sent: event.direction === 'sent', text, target: space.target });
    }
  }
  return [...spaces.values()];
}

export function activityTotals(group: AgentActivityGroup, t: ChatTranslator) {
  let received = 0, sent = 0;
  for (const event of group.events) {
    if (event.direction === 'received') received += event.count;
    if (event.direction === 'sent') sent += event.count;
  }
  if (!received && !sent) return t('transcript.activityPending');
  const spaces = activitySpaces(group).length;
  return t(spaces === 1 ? 'transcript.activityTotalOne' : 'transcript.activityTotals', { received, sent, spaces });
}
