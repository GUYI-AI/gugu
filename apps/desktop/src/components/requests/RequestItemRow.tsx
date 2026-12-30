import { atCapacity, useFriendLimit } from '@/lib/usage/useLimitItems'
import { useRef, useState } from 'react'
import type { ContactGroupChat } from '@gugu/core/shared/types/contacts'
import type { RequestAction, RequestItem } from '../../lib/requests/requestItems'
import { rendererLogger } from '../../lib/log'
import { DetailFooter, RequestRow } from './RequestRow'
import { RequestDetailSheet } from './RequestDetailSheet'

const requestLog = rendererLogger('contacts/requests')

/** One request on the page: its row, the sheet the row opens, and the refusal of an answer under it. */
export function RequestItemRow({ item, phone, onOpenGroupChat }: { item: RequestItem; phone: boolean; onOpenGroupChat?: (group: ContactGroupChat) => void }) {
  const quota = useFriendLimit(item.pending && !!item.addsFriend, false)
  const full = atCapacity(quota)
  const busyRef = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState(false)

  const answer = (action: RequestAction) => () => {
    if (busyRef.current) return
    busyRef.current = true
    setOpen(false)
    setBusy(true)
    setError(null)
    action.run()
      .then((group) => { if (group) onOpenGroupChat?.(group) })
      .catch((cause: unknown) => {
        requestLog.error({ key: item.key, error: String(cause) }, 'request decision failed')
        setError(item.failure(cause))
      })
      .finally(() => { busyRef.current = false; setBusy(false) })
  }
  // 同一种请求行(头像 · 谁 · 一行说明 · 行尾按钮或灰字状态),点行看详情。
  const actions = {
    status: item.status,
    loading: busy,
    onAccept: full ? undefined : answer(item.accept),
    acceptLabel: item.accept.label,
    onReject: item.reject && answer(item.reject),
    rejectLabel: item.reject?.label,
  }
  return (
    <div {...item.data.wrapper}>
      <RequestRow
        person={item.person}
        phone={phone}
        name={item.name}
        sub={item.line}
        createdAt={item.createdAt}
        onOpen={() => setOpen(true)}
        selected={open}
        {...actions}
        acceptData={item.accept.data}
        rejectData={item.reject?.data}
        rowData={item.data.row}
      />
      {!error && full && quota?.message && <div role="status" className="!px-3 !pb-2 text-[length:var(--font-caption)] text-[var(--text-secondary)]">{quota.message}</div>}
      {error ? <div role="alert" className="!px-2 !pb-2 text-[length:var(--font-caption)] text-[var(--danger-fg)]">{error}</div> : null}
      {open && item.detail ? (
        <RequestDetailSheet
          peer={item.detail.peer}
          context={item.detail.context}
          message={item.detail.message}
          onClose={() => setOpen(false)}
          footer={<DetailFooter {...actions} />}
        />
      ) : null}
    </div>
  )
}
