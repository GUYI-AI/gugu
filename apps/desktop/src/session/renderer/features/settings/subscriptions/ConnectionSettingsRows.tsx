import { Unknown } from '@/components/ui/Unknown';
import type { ReactNode } from 'react'
import type { HarnessConnection } from '@gugu/session-core/workspace-server/agent-config'
import { SettingsGroup, SettingsRow } from '@/components/settings/SettingsPrimitives'
import { Button } from '@renderer/lib/ui/button'
import { Select, SelectContent, SelectTrigger, SelectValue } from '@renderer/lib/ui/select'
import { useSessionMessages } from '@renderer/localization/use-session-messages'
import './connection-settings.css'

function renderAddConnectionRow({ agentId, onAdd, addHint, busy, form, translate }: {
  agentId: string
  onAdd: () => void
  addHint: string
  busy: boolean
  form: ReactNode
  translate: ReturnType<typeof useSessionMessages>['translate']
}) {
  return (
    // 表单就地展开在这一行里(照「来源」那一行的「自定义路径」):展开期间「添加」收起,收回去靠表单里的「取消」。
    <SettingsRow
      title={translate('subscriptions.connections.add')}
      description={addHint}
      control={
        form ? undefined : (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={onAdd}
            data-testid={`subscription-add-${agentId}`}
          >
            {translate('agentsPage.addConnectionAction')}
          </Button>
        )
      }
    >
      {form && <div className="agent-connection-form pt-1">{form}</div>}
    </SettingsRow>
  )
}

/**
 * 一家的「连接」:当前连接(带这一家的状态那一行)与添加连接。订阅页那一行与资源库详情画的都是这一块,
 * 同一份读数、同一组按钮(owner 2026-11-12:「你非得每个都不一样干嘛」)。
 */
export function ConnectionSettingsRows({
  agentId,
  connections,
  open,
  onOpenChange,
  onSelect,
  onAdd,
  addHint,
  busy,
  description,
  notice,
  signIn,
  unreadable = false,
  embedded = false,
  children,
  form,
  localConfiguration
}: {
  agentId: string
  /** 只列真有东西的连接;undefined = 还在读。 */
  connections: HarnessConnection[] | undefined
  open: boolean
  onOpenChange: (open: boolean) => void
  onSelect: (id: string) => void
  /** 缺席 = 这家此刻没有能加的方式:「添加连接」这一行不画。 */
  onAdd?: () => void
  addHint: string
  busy: boolean
  description: ReactNode
  notice: ReactNode
  /** 当前账号常驻的登录入口,摆在选择框左边。 */
  signIn?: ReactNode
  /** 连接列表读不出(原因在 `notice` 里):不摆一个一直「正在检查」的选择框。 */
  unreadable?: boolean
  embedded?: boolean
  children: ReactNode
  /** 「添加连接」的就地表单;给了就展开在那一行里。 */
  form: ReactNode
  localConfiguration: ReactNode
}) {
  const { translate } = useSessionMessages()
  const current = connections?.find((c) => c.current)
  const name =
    current?.kind === 'native' ? translate('subscriptions.connections.existing') : current?.name
  const rows = (
    <>
      <SettingsRow
        title={translate('agentsPage.currentConnection')}
        description={description}
        control={
          <div className="flex items-center gap-2">
            {signIn}
            {unreadable ? null : connections?.length === 0 ? (
              // 一个连接都没有:照实写没有,❌ 摆一个只能选空气的选择框。
              <span
                className="text-sm text-foreground-muted"
                data-testid={`subscription-no-connection-${agentId}`}
              >
                {translate('agentsPage.noConnection')}
              </span>
            ) : (
              <Select
                items={connections?.map((c) => ({
                  value: c.id,
                  label:
                    c.kind === 'native' ? translate('subscriptions.connections.existing') : c.name
                }))}
                value={current?.id ?? null}
                open={open}
                onOpenChange={onOpenChange}
                onValueChange={(value) => {
                  if (value !== null) onSelect(String(value))
                }}
                disabled={busy || !connections}
              >
                <SelectTrigger
                  className="w-[156px]"
                  aria-label={translate('agentsPage.currentConnection')}
                  data-testid={`subscription-switch-${agentId}`}
                >
                  <SelectValue>
                    {name ?? (connections ? translate('agentsPage.noConnection') : <Unknown className="w-20" />)}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent align="end" className="min-w-[300px]">
                  {children}
                </SelectContent>
              </Select>
            )}
          </div>
        }
      >
        {notice}
      </SettingsRow>
      {onAdd && renderAddConnectionRow({ agentId, onAdd, addHint, busy, form, translate })}
      {localConfiguration}
    </>
  )
  if (embedded)
    return (
      <div className="agent-connection-rows" data-testid={`connection-block-${agentId}`}>
        {rows}
      </div>
    )
  return (
    <SettingsGroup
      title={translate('agentsPage.connectionGroup')}
      className="agent-connection-settings"
      data-testid={`connection-block-${agentId}`}
    >
      {rows}
    </SettingsGroup>
  )
}

/**
 * An engine whose only account is its CLI's own sign-in (`agentSignsInOnly`): one row, its status and one button.
 * The button opens that engine's sign-in (where it asks which of its sign-ins, CodeBuddy's two for instance).
 */
export function AccountSignInRow({ agentId, name, description, signedIn, canSignIn, onSignIn, embedded = false }: {
  agentId: string
  name: string
  /** The engine's status line: not signed in, the account, or why it could not be read. */
  description: ReactNode
  signedIn: boolean
  /** Not installed (or not yet read): the button is there but cannot run. */
  canSignIn: boolean
  onSignIn: () => void
  embedded?: boolean
}) {
  const { translate } = useSessionMessages()
  const row = (
    <SettingsRow
      title={translate('agentsPage.accountRow', { name })}
      description={description}
      control={
        <Button size="sm" variant="outline" disabled={!canSignIn} onClick={onSignIn} data-testid={`subscription-sign-in-${agentId}`}>
          {translate(signedIn ? 'subscriptions.connections.signInAgain' : 'subscriptions.connections.signIn')}
        </Button>
      }
    />
  )
  if (embedded) return <div className="agent-connection-rows" data-testid={`connection-block-${agentId}`}>{row}</div>
  return (
    <SettingsGroup title={translate('agentsPage.accountGroup')} className="agent-connection-settings" data-testid={`connection-block-${agentId}`}>
      {row}
    </SettingsGroup>
  )
}
