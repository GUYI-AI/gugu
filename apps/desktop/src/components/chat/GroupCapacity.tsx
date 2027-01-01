import { useMobileShell } from '@/hooks/useMobileShell'
import type { ResourceItem } from '@/lib/usage/resources'
import { atCapacity, useGroupLimits } from '@/lib/usage/useLimitItems'
import '../usage/creation-capacity.css'

const MEMBERS = ['group_members']

export function GroupCapacity({ chatId, management = false }: { chatId: string; management?: boolean }) {
  const mobile = useMobileShell()
  const { members, bots } = useGroupLimits(chatId, true, management ? MEMBERS : undefined)
  const rows = (management ? [members] : [members, bots])
    .filter((row): row is ResourceItem => !!row?.message && !row.observe_only && (atCapacity(row) || row.warning))
  if (!rows.length) return null
  return <div role="status" data-testid="group-capacity"
    className="gg-group-capacity" data-management={management || undefined} data-phone={mobile || undefined}>
    {rows.map(row => <div key={row.key} className="gg-creation-limit" data-near={!atCapacity(row) || undefined}>
      {row.message}
    </div>)}
  </div>
}
