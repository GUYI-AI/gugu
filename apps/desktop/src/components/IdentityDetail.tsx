import { useChatStore } from '@/store/chatContext'
import type { IdentityDetailProps } from '@gugu/edition-api/contract/renderer'
import { edition } from '@gugu/edition/renderer'

/** Only the account shell has the directory context, including when portaled into a session. */
export function IdentityDetail({ id, ...props }: Omit<IdentityDetailProps, 'id'> & { id?: string | null }) {
  const Detail = edition.directory.IdentityDetail
  if (!id || !Detail) return null
  if (props.placement === 'card' && props.agent) return <AgentCardDetail key={id} id={id} {...props} />
  return <Detail key={id} id={id} {...props} />
}

function AgentCardDetail(props: IdentityDetailProps) {
  const { identitiesById } = useChatStore('identitiesById')
  const Detail = edition.directory.IdentityDetail!
  return <Detail {...props} directoryName={identitiesById[props.id]?.display_name} />
}
