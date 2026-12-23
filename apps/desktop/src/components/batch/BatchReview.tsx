import { useEffect, useRef, useState, type ReactNode } from 'react'
import { X, RotateCcw, AlertTriangle } from '@/lib/icons'
import {
  affected,
  exposure,
  ruleBackup,
  type Port,
  isMessage,
  nameOf,
  needsNumber,
  reversible,
  detail,
  type Run,
  sizeOf,
  titles,
  units,
  type Row,
  type Task,
} from './batch'

export function Modal({
  title,
  close,
  children,
  footer,
  busy = false,
}: {
  title: string
  close: () => void
  children: ReactNode
  footer: ReactNode
  busy?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const node = ref.current!
    node.showModal()
    return () => node.close()
  }, [])
  return (
    <dialog
      className="gb gb-modal"
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) close()
      }}
    >
      <header>
        <h2>{title}</h2>
        <button aria-label="关闭" disabled={busy} onClick={close}>
          <X size={18} />
        </button>
      </header>
      <div className="gb-scroll">{children}</div>
      <footer>{footer}</footer>
    </dialog>
  )
}

function FileReview({
  rows,
  excluded,
  toggle,
}: {
  rows: Row[]
  excluded: Set<string>
  toggle: (id: string) => void
}) {
  const guarded = rows.filter((r) => r.skip)
  const byGroup = Map.groupBy(affected(rows), (r) => r.target.id)
  const repeated = new Map<string, Set<string>>()
  for (const r of rows) {
    const name = detail(r).split('/').pop()!
    if (!repeated.has(name)) repeated.set(name, new Set())
    repeated.get(name)!.add(r.target.id)
  }
  return (
    <>
      {!!guarded.length && (
        <details className="gb-box">
          <summary>已排除 {guarded.length} 项 · 查看原因</summary>
          {guarded.map((r) => (
            <p key={r.key}>
              {nameOf(r.target)} / {detail(r)} · {r.skip}
            </p>
          ))}
        </details>
      )}
      {[...byGroup].map(([id, items]) => (
        <div className="gb-box" key={id}>
          <strong>
            {nameOf(items[0].target)} · 选中 {items.filter((r) => !excluded.has(r.key)).length} 个
          </strong>
          {items.map(
            (r) =>
              r.action.kind === 'file' && (
                <label key={r.key} className="gb-row">
                  <input type="checkbox" checked={!excluded.has(r.key)} onChange={() => toggle(r.key)} />
                  <span className="gb-grow">
                    {r.action.file.path}
                    {(repeated.get(r.action.file.path.split('/').pop()!)?.size ?? 0) > 1 && <em>跨群同名</em>}
                    <small>
                      {r.action.file.created.slice(0, 10)} · {sizeOf(r.action.file.size)}
                    </small>
                  </span>
                  {excluded.has(r.key) && <em className="good">已保留</em>}
                </label>
              ),
          )}
        </div>
      ))}
    </>
  )
}
function RuleDiff({ row, restore = false }: { row: Row; restore?: boolean }) {
  const a = row.action
  if (a.kind !== 'rule') return null
  return (
    <div className="gb-diff">
      <div>
        <small>{restore ? '当前规则' : '原规则全文'}</small>
        <p>{a.before || '（未设置）'}</p>
      </div>
      <div>
        <small>{restore ? '恢复为' : '变更后全文'}</small>
        <p>{a.after || '（清空，恢复原状态）'}</p>
      </div>
    </div>
  )
}
export interface ReviewState {
  task: Task
  rows: Row[]
  restore?: boolean
  trial?: boolean
  retry?: boolean
}
function ModelRisk({ row }: { row: Row }) {
  const a = row.action
  if (a.kind !== 'model') return null
  const n = row.target.groups?.length ?? 0
  const changing = a.before.source !== a.after.source || a.after.source === 'default'
  return (
    <>
      <small>
        所属群 · {n} 个{n > 1 ? '，所有群都会受影响' : ''}
      </small>
      {!row.skip && (
        <div className="gb-note amber">
          {changing
            ? '更换来源或恢复默认配置，已有会话可能重开并丢失上下文。'
            : '同来源优先尝试即时切换，更换连接或引擎不支持时可能重开会话。'}
          无活动会话时下次生效。
        </div>
      )}
    </>
  )
}
export function Review({
  review,
  close,
  run,
  excluded,
  toggle,
  exportRules,
}: {
  exportRules?: Port['exportRules']
  review: ReviewState
  close: () => void
  run: (items: Row[]) => void
  excluded: Set<string>
  toggle: (key: string) => void
}) {
  const { task, rows, restore, trial, retry } = review
  const [typed, setTyped] = useState('')
  const [sample, pick] = useState(affected(rows)[0]?.key)
  const candidates = affected(rows).filter((r) => !excluded.has(r.key))
  const ready = trial ? candidates.filter((r) => r.key === sample) : candidates
  const count = ready.length
  const risk = needsNumber(task) || (!!restore && task === 'append')
  const [saving, setSaving] = useState(false)
  const [saved, markSaved] = useState('')
  const wake = exposure(ready)
  async function download() {
    if (!exportRules || saving) return
    setSaving(true)
    try {
      const value = await exportRules(
        ruleBackup(ready),
        'group-rules-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json',
      )
      markSaved(value.saved ? '已导出，可按群手动恢复。' : '已取消导出')
    } catch {
      markSaved('导出失败，请检查保存位置。')
    } finally {
      setSaving(false)
    }
  }
  const action = restore ? '恢复配置' : trial ? '试发' : retry ? '重试' : titles[task]
  const summary = count + ' ' + units[task]
  const protectedRule = task === 'replace' || (restore && task === 'append')
  return (
    <Modal
      busy={saving}
      title={'预演 · ' + action}
      close={close}
      footer={
        <>
          {risk && (
            <label className="gb-confirm">
              输入 <b>{count}</b> 确认
              <input
                aria-label="确认数量"
                inputMode="numeric"
                autoComplete="off"
                value={typed}
                placeholder="数量"
                onChange={(e) => setTyped(e.target.value)}
              />
            </label>
          )}
          <button className="gb-secondary" disabled={saving} onClick={close}>
            取消
          </button>
          <button
            className={'gb-primary ' + (task === 'files' || protectedRule ? 'danger' : '')}
            disabled={saving || !count || (risk && typed !== String(count))}
            onClick={() => run(ready)}
          >
            确认{action} · {count}
          </button>
        </>
      }
    >
      <div className={'gb-note ' + (task === 'files' || protectedRule ? 'red' : 'amber')}>
        <AlertTriangle size={17} />
        <div>
          <strong>
            {action} · {summary}
          </strong>
          {protectedRule ? (
            <p>
              {restore
                ? '将恢复到操作前的全文。当前规则与上次写入不一致的群会跳过。'
                : '原规则全文会被替换，包括其他人写的部分。系统没有逐段作者记录。'}
              关闭窗口后无法一键恢复，请先导出原规则。
            </p>
          ) : task === 'append' ? (
            <p>只在末尾新增，请人工核对语义冲突。</p>
          ) : task === 'files' ? (
            <p>只删除勾选的群文件，无法从这里恢复。取消勾选可保留。</p>
          ) : task === 'models' ? (
            <p>
              影响 Agent
              所在的全部群。设备可能重开会话、丢失部分上下文或下次才生效。切换计费来源或更高价模型可能增加消耗。恢复配置不会恢复上下文。
            </p>
          ) : (
            <p>
              消息无法在这里撤回。
              {wake.missing
                ? '部分群监听情况未知。'
                : '按接收对象及主动监听成员去重，约 ' + wake.count + ' 个 Agent 可能响应。'}
              多群响应可能多次消耗额度。
            </p>
          )}
        </div>
      </div>
      {protectedRule && exportRules && (
        <div className="gb-flex">
          <button className="gb-secondary" disabled={saving} onClick={() => void download()}>
            导出原规则
          </button>
          <small role="status">{saved || 'JSON 明文，仅含本次待改群的标识和原规则，请妥善保管。'}</small>
        </div>
      )}
      {trial && (
        <label>
          试发对象
          <select
            aria-label="试发对象"
            value={sample}
            onChange={(e) => {
              pick(e.target.value)
              setTyped('')
            }}
          >
            {candidates.map((r) => (
              <option key={r.key} value={r.key}>
                {nameOf(r.target)}
              </option>
            ))}
          </select>
        </label>
      )}
      {task === 'files' ? (
        <FileReview
          rows={rows}
          excluded={excluded}
          toggle={(id) => {
            setTyped('')
            toggle(id)
          }}
        />
      ) : (
        (trial ? ready : rows).map((r) => (
          <div className="gb-box" key={r.key}>
            <strong>{nameOf(r.target)}</strong>
            {r.skip ? (
              <p>跳过 · {r.skip}</p>
            ) : r.action.kind === 'rule' ? (
              <RuleDiff row={r} restore={restore} />
            ) : (
              <p>{detail(r)}</p>
            )}
            {r.action.kind === 'model' && <ModelRisk row={r} />}
          </div>
        ))
      )}
    </Modal>
  )
}
const status = { done: '完成', pending: '待核实 / 生效', failed: '失败', skipped: '跳过', unknown: '结果未知' }
export function ResultView({
  run,
  close,
  review,
  send,
  more,
}: {
  run: Run
  close: () => void
  review: (p: ReviewState) => void
  send?: (ids: string[]) => void
  more?: () => void
}) {
  const { results, task, restore } = run
  const applied = results.filter((r) => r.status === 'done')
  const failed = results.filter(
    (r) => (r.status === 'failed' || r.status === 'unknown') && r.action.kind === 'message',
  )
  const previous = applied.flatMap(reversible)
  const undo = (rows: Row[]) => review({ task, rows: rows.map((r) => ({ ...r, restoring: true })), restore: true })
  return (
    <Modal
      title={'操作结果 · ' + (restore ? '恢复配置' : titles[task])}
      close={close}
      footer={
        <>
          {!!failed.length && !restore && (
            <button className="gb-secondary" onClick={() => review({ task, rows: failed, retry: true })}>
              仅重试未确认项 · {failed.length}
            </button>
          )}
          {!!previous.length && !restore && (
            <button className="gb-secondary" onClick={() => undo(previous)}>
              <RotateCcw size={15} />
              恢复配置 · {previous.length}
            </button>
          )}
          <button className="gb-secondary" onClick={close}>
            完成
          </button>
          {task === 'models' && send && !restore && !!applied.length && (
            <button className="gb-primary" onClick={() => send(applied.map((r) => r.target.id))}>
              发给已生效的 {applied.length} 个
            </button>
          )}
          {isMessage(task) && run.trial && applied.length > 0 && more && (
            <button className="gb-primary" onClick={more}>
              预演剩余消息
            </button>
          )}
        </>
      }
    >
      <div className="gb-note">
        {run.when} ·{' '}
        {Object.entries(status)
          .map(([k, s]) => {
            const n = results.filter((r) => r.status === k).length
            return n ? s + ' ' + n : null
          })
          .filter(Boolean)
          .join('　')}
        {run.excludedCount > 0 ? '　预演排除 ' + run.excludedCount : ''}
      </div>
      {results.map((r) => (
        <div key={r.key} className="gb-box">
          <div className="gb-flex">
            <strong className="gb-grow">{nameOf(r.target)}</strong>
            <em className={r.status === 'done' ? 'good' : 'warn'}>{status[r.status]}</em>
            {(r.status === 'pending' || r.status === 'failed') && r.action.kind === 'model' && !restore && (
              <button className="gb-secondary" onClick={() => undo(reversible(r))}>
                申请恢复原模型
              </button>
            )}
          </div>
          <p>{r.detail}</p>
          {r.action.kind === 'rule' ? <RuleDiff row={r} restore={restore} /> : <small>{detail(r)}</small>}
        </div>
      ))}
      {results.some((r) => r.status === 'unknown') && <small>结果未知的项目请先核对当前状态。</small>}
      {task === 'models' && <small>设备命令可能仍在处理。恢复会再提交一次原配置，无法取消已经发出的命令。</small>}
      {failed.length > 0 && isMessage(task) && <small>重试沿用原消息 ID，避免回执丢失后重复投递。</small>}
    </Modal>
  )
}
