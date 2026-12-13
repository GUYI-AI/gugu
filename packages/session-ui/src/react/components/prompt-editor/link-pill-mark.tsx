import { Bot, ListChecks, MessageSquare, Reply, User, Users } from '../../../icons';
import type { LinkPillKind } from './link-resolver';

const marks = { group: Users, topic: MessageSquare, message: Reply, session: ListChecks, person: User, agent: Bot };

export function LinkPillMark({ kind }: { kind: Exclude<LinkPillKind, 'file'> }) {
  const Mark = marks[kind];
  return <Mark size={12} />;
}
