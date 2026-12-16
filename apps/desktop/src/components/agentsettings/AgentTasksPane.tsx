// #987 定时任务 pane — data-pane="tasks"。设计稿只给空态；列表/建表单按 gg-as 设计系统补。
// 给 agent 配周期 prompt（间隔 + 内容），到点经设备运行时 tick → ACP deliver 触发 agent 回合（owner↔agent 私聊里）。
import { messageForUser } from '@/lib/userFacingError'
import { useState } from 'react'
import { refreshFailure, replica, useEntry, useReplica } from '../../lib/replica'
import { SquarePlus, Trash2 } from '@/lib/icons'
import { Button } from '../ui/Button'
import { IconButton } from '../ui/IconButton'
import { Unknown } from '../ui/Unknown'
import { useMobileShell } from '../../hooks/useMobileShell'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { useAuth } from '../../store/auth'
import { agentScheduledTaskService, type AgentScheduledTask } from '../../lib/agentScheduledTasks'
import type { AgentSettingsPaneProps } from './types'
import { agentSettingsPaneClass, asClass, profileInputClass } from './agentSettingsStyles'

/** An agent's scheduled tasks (account replica, one reading per agent). */
const agentScheduledTasks = replica({
  name: 'agentScheduledTasks',
  scope: 'account',
  networkRead: ({ signal }, _owner: string, agentId: string) => agentScheduledTaskService.list(agentId, signal),
})

const INTERVAL_PRESETS: { labelKey: string; seconds: number }[] = [
  { labelKey: 'preset30Minutes', seconds: 1800 },
  { labelKey: 'presetHour', seconds: 3600 },
  { labelKey: 'preset3Hours', seconds: 10800 },
  { labelKey: 'presetDay', seconds: 86400 },
  { labelKey: 'presetWeek', seconds: 604800 },
]

function intervalLabel(seconds: number | null, t: TFunction<'agents'>): string {
  if (!seconds) return t('settings.tasks.once')
  if (seconds % 86400 === 0) return t('settings.tasks.everyDays', { count: seconds / 86400 })
  if (seconds % 3600 === 0) return t('settings.tasks.everyHours', { count: seconds / 3600 })
  if (seconds % 60 === 0) return t('settings.tasks.everyMinutes', { count: seconds / 60 })
  return t('settings.tasks.everySeconds', { count: seconds })
}

function nextRunLabel(iso: string | null, enabled: boolean, t: TFunction<'agents'>): string {
  if (!enabled) return t('settings.tasks.paused')
  if (!iso) return t('settings.tasks.unscheduled')
  const timestamp = Date.parse(iso)
  if (!Number.isFinite(timestamp)) return t('settings.tasks.unscheduled')
  const diffMin = Math.round((timestamp - Date.now()) / 60000)
  if (diffMin <= 0) return t('settings.tasks.soon')
  if (diffMin < 60) return t('settings.tasks.minutesLater', { count: diffMin })
  const hr = Math.round(diffMin / 60)
  if (hr < 24) return t('settings.tasks.hoursLater', { count: hr })
  return t('settings.tasks.daysLater', { count: Math.round(hr / 24) })
}

function AgentTasksHeader({ mobile, count, showForm, onToggle, t }: {
  mobile: boolean; count: number | null; showForm: boolean; onToggle: () => void; t: TFunction<'agents'>
}) {
  return (
    <div className={mobile ? "mb-[6px] flex" : asClass.tasksHead}>
      {/* Not read yet: the count's place is a placeholder, ❌「（0）」. */}
      {!mobile && <div className={asClass.tasksHeading}>{count !== null ? t('settings.tasks.title', { count }) : <>{t('settings.tasks.titleLabel')} <Unknown className="w-[2ch]" /></>}</div>}
      <Button size="sm" variant={mobile ? "ghost" : "primary"}
        className={mobile ? "justify-start border-x-0 px-0 text-[length:var(--font-prose-phone)] leading-[var(--lh-prose-phone)] text-[var(--fg)]" : undefined}
        onClick={onToggle} data-testid="agent-task-add">
        {!mobile && <SquarePlus size={13} />}
        {showForm ? t('common.collapse') : t('common.add')}
      </Button>
    </div>
  )
}

export function AgentTasksPane({ agent }: AgentSettingsPaneProps) {
  const mobile = useMobileShell()
  const { t } = useTranslation('agents')
  const { user } = useAuth()
  const ownerUserId = user?.id ?? null
  // One reading per agent: reopening the pane shows its tasks at once while they are read again.
  const reading = useReplica(agentScheduledTasks, [agent.id])
  const tasks = reading.state === 'value' ? reading.value : null
  const loading = reading.state === 'unknown'
  const [actionError, setError] = useState<string | null>(null)
  const readError = refreshFailure(reading)
  const error = actionError ?? (readError ? (readError.message || t('settings.tasks.loadFailed')) : null)
  // Edits land after an await (a rollback, a removal): bound to the account this render drew, ❌ the next one's tasks.
  const entry = useEntry(agentScheduledTasks, [agent.id])
  const setTasks = (edit: (tasks: AgentScheduledTask[]) => AgentScheduledTask[]) => entry?.set((now) => now && edit(now))
  const [showForm, setShowForm] = useState(false)
  const [prompt, setPrompt] = useState('')
  const [intervalSeconds, setIntervalSeconds] = useState(INTERVAL_PRESETS[1].seconds)
  const [busy, setBusy] = useState(false)

  const reload = async () => { setError(null); await agentScheduledTasks.refresh(agent.id) }

  const canSubmit = !!ownerUserId && prompt.trim().length > 0 && !busy
  const handleCreate = async () => {
    if (!canSubmit) return
    setBusy(true)
    setError(null)
    try {
      await agentScheduledTaskService.create({ agentUserId: agent.id, ownerUserId, prompt, intervalSeconds })
      setPrompt('')
      setShowForm(false)
      await reload()
    } catch (e) {
      setError(messageForUser(e, { fallback: t('settings.tasks.createFailed'), scope: 'agents/tasks-createFailed' }))
    } finally {
      setBusy(false)
    }
  }

  const handleToggle = async (task: AgentScheduledTask) => {
    const updateEnabled = (enabled: boolean) => setTasks((list) => list.map((row) => row.id === task.id ? { ...row, enabled } : row))
    updateEnabled(!task.enabled)
    try {
      await agentScheduledTaskService.setEnabled(task.id, !task.enabled)
      await reload()
    } catch (error) {
      updateEnabled(task.enabled)
      setError(messageForUser(error, { fallback: t('settings.tasks.operationFailed'), scope: 'agents/tasks-operationFailed' }))
    }
  }

  const handleRemove = async (task: AgentScheduledTask) => {
    try {
      await agentScheduledTaskService.remove(task.id)
      setTasks((prev) => prev.filter((t) => t.id !== task.id))
    } catch (e) {
      setError(messageForUser(e, { fallback: t('settings.tasks.deleteFailed'), scope: 'agents/tasks-deleteFailed' }))
    }
  }

  return (
    <div className={agentSettingsPaneClass(true)} data-pane="tasks">
      <AgentTasksHeader mobile={mobile} count={reading.state === 'value' ? reading.value.length : null}
        showForm={showForm} onToggle={() => setShowForm(v => !v)} t={t} />

      {showForm && (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
            padding: 12,
            marginBottom: 12,
            border: '1px solid var(--border-color)',
            borderRadius: 'var(--radius-surface)',
            background: 'var(--bg-secondary)',
          }}
        >
          <div>
            <div className={asClass.profileLabel}>{t('settings.tasks.content')}</div>
            <textarea
              className={profileInputClass('textarea')}
              placeholder={t('settings.tasks.placeholder')}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              data-testid="agent-task-prompt"
            />
          </div>
          <div>
            <div className={asClass.profileLabel}>{t('settings.tasks.interval')}</div>
            <select
              className={asClass.aiModelSelect}
              value={intervalSeconds}
              onChange={(e) => setIntervalSeconds(Number(e.target.value))}
              data-testid="agent-task-interval"
            >
              {INTERVAL_PRESETS.map((p) => (
                <option key={p.seconds} value={p.seconds}>
                  {t(`settings.tasks.${p.labelKey}`)}
                </option>
              ))}
            </select>
          </div>
          <Button variant="primary" size="xl" disabled={!canSubmit} onClick={handleCreate} data-testid="agent-task-save">
            {busy ? t('settings.tasks.creating') : t('settings.tasks.create')}
          </Button>
        </div>
      )}

      {error && <div style={{ fontSize: 'var(--font-body)', color: 'var(--danger-fg)', marginBottom: 10 }}>{error}</div>}

      {tasks === null ? (
        loading ? <div className={asClass.tasksLoading}>{t('settings.tasks.loading')}</div> : null
      ) : tasks.length === 0 ? (
        <div className={mobile ? "text-[length:var(--font-caption)] leading-[calc(16px*var(--text-scale,1))] text-[var(--muted-fg)]" : asClass.tasksEmpty}>
          {!mobile && <div className={asClass.tasksIconBox}>
            <svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24">
              <g fill="none" stroke="currentColor" strokeWidth="1.5">
                <path d="M16 4.002c2.175.012 3.353.109 4.121.877C21 5.758 21 7.172 21 10v6c0 2.829 0 4.243-.879 5.122C19.243 22 17.828 22 15 22H9c-2.828 0-4.243 0-5.121-.878C3 20.242 3 18.829 3 16v-6c0-2.828 0-4.242.879-5.121c.768-.768 1.946-.865 4.121-.877" />
                <path strokeLinecap="round" d="M8 14h8m-9-3.5h10m-8 7h6" />
                <path d="M8 3.5A1.5 1.5 0 0 1 9.5 2h5A1.5 1.5 0 0 1 16 3.5v1A1.5 1.5 0 0 1 14.5 6h-5A1.5 1.5 0 0 1 8 4.5z" />
              </g>
            </svg>
          </div>}
          <div>{t('settings.tasks.empty')}</div>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {tasks.map((task) => (
            <div
              key={task.id}
              data-testid="agent-task-row"
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: 10,
                padding: '10px 12px',
                border: '1px solid var(--border-color)',
                borderRadius: 'var(--radius-surface)',
                background: 'var(--bg-secondary)',
                opacity: task.enabled ? 1 : 0.62,
              }}
            >
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 'var(--font-body)', color: 'var(--fg)', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                  {task.title || task.prompt}
                </div>
                <div style={{ fontSize: 'var(--font-caption)', color: 'var(--text-secondary)', marginTop: 4 }}>
                  {intervalLabel(task.intervalSeconds, t)}  {nextRunLabel(task.nextRunAt, task.enabled, t)}
                </div>
              </div>
              <Button size="sm" className="shrink-0" onClick={() => handleToggle(task)} data-testid="agent-task-toggle">
                {task.enabled ? t('settings.tasks.pause') : t('settings.tasks.enable')}
              </Button>
              <IconButton onClick={() => handleRemove(task)} data-testid="agent-task-delete" aria-label={t('settings.tasks.delete')}>
                <Trash2 className="text-[var(--danger-fg)]" />
              </IconButton>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
