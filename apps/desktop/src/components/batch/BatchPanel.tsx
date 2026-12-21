import { useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  Bot,
  Folder,
  History,
  Layers,
  MessageSquare,
  RefreshCw,
  Search,
  Settings2,
  Trash,
  Users,
  X,
} from '@/lib/icons'
import {
  detail,
  titles,
  units,
  exposure,
  fileFilterSet,
  type Run,
  affected,
  block,
  emptyDraft,
  execute,
  forAgents,
  freeze,
  isMessage,
  messageKey,
  modelKey,
  nameOf,
  plan,
  type Choice,
  type Draft,
  type Port,
  type Result,
  type Row,
  type Target,
  type Task,
} from './batch'
import { Modal, Review, ResultView, type ReviewState } from './BatchReview'
import { useBatchData } from './useBatchData'
import './batch.css'

interface Props {
  groups: Target[]
  agents: Target[]
  port: Port
  onClose: () => void
  notice?: string
}
type View =
  | { kind: 'review'; review: ReviewState }
  | { kind: 'exit' }
  | { kind: 'history' }
  | { kind: 'sets' }
  | { kind: 'result'; run: Run }
type Combination = { name: string; agents: boolean; ids: string[] }
const tabs = [
  ['append', '管群', Users],
  ['groups', '发消息', MessageSquare],
  ['models', '换模型', Settings2],
] as const
const role = { owner: '群主', admin: '管理员', member: '成员' }
function Face({ target }: { target: Target }) {
  return (
    <span className={'gb-face tone-' + (target.id.charCodeAt(target.id.length - 1) % 5)} aria-hidden="true">
      {target.key === 'agent' ? <Bot size={17} /> : Array.from(target.name).slice(0, 2).join('')}
    </span>
  )
}
function ModelFields({
  targets,
  data,
  draft,
  patch,
}: {
  targets: Target[]
  data: ReturnType<typeof useBatchData>['data']
  draft: Draft
  patch: (p: Partial<Draft>) => void
}) {
  const engines = Map.groupBy(targets, (x) => x.engine)
  return (
    <>
      <div className="gb-note">
        按引擎选择，同一 Agent 所在的全部群都会受影响。只列出所选设备提供的模型，逐台校验兼容性。
      </div>
      {targets.length === 0 && <p>请先勾选要更换模型的 Agent。</p>}
      {[...engines].map(([engine, items]) => {
        if (!engine) return null
        const choices = new Map<string, Choice>()
        for (const x of items) for (const c of data[x.id]?.models?.choices ?? []) choices.set(modelKey(c.model), c)
        const current = draft.goals[engine]
        return (
          <section key={engine} className="gb-box">
            <div className="gb-flex">
              <Bot size={18} />
              <strong className="gb-grow">{engine}</strong>
              <small>已选 {items.length} 个</small>
            </div>
            <select
              aria-label={engine + ' 目标模型'}
              value={choices.has(current) ? current : ''}
              onChange={(e) => patch({ goals: { ...draft.goals, [engine]: e.target.value } })}
            >
              <option value="">请选择目标模型</option>
              {[...choices].map(([id, c]) => (
                <option value={id} key={id}>
                  {c.label}
                </option>
              ))}
            </select>
          </section>
        )
      })}
      <small>“自有”沿用设备的 CLI 配置，“平台”使用咕咕额度。恢复旧配置前会重新检查设备和模型。</small>
    </>
  )
}

export function BatchPanel({ groups, agents, port, onClose, notice }: Props) {
  const [task, setTask] = useState<Task>('append')
  const [picked, pick] = useState<string[]>([])
  const [draft, set] = useState<Draft>(emptyDraft)
  const [filter, search] = useState(''),
    [scope, choose] = useState(''),
    [only, focus] = useState(false)
  const [excluded, exclude] = useState(new Set<string>())
  const [revision, refresh] = useState(0)
  const [view, show] = useState<View | null>(null)
  const [history, record] = useState<Run[]>([])
  const [saved, save] = useState<Combination[]>([]),
    [label, nameSet] = useState('')
  const [sent, mark] = useState(new Set<string>())
  const [busy, progress] = useState(''),
    [stopping, stop] = useState(false)
  const root = useRef<HTMLDialogElement>(null)
  const locked = useRef(false),
    cancel = useRef(false),
    alive = useRef(false),
    seq = useRef(0)
  useEffect(() => {
    alive.current = true
    const el = root.current!
    el.showModal()
    return () => {
      alive.current = false
      cancel.current = true
      el.close()
    }
  }, [])
  const agentMode = forAgents(task),
    messaging = isMessage(task)
  const all = agentMode ? agents : groups
  const chosen = all.filter((x) => picked.includes(x.id))
  const needsFilter = task === 'files' && !fileFilterSet(draft)
  const { data, loading } = useBatchData(port, task, needsFilter ? [] : chosen, revision)
  const filtered = all.filter(
    (x) =>
      (!only || picked.includes(x.id)) &&
      (!scope || x.groups?.includes(scope)) &&
      [x.name, x.engine, x.number, x.id].join(' ').toLowerCase().includes(filter.trim().toLowerCase()),
  )
  const enabled = filtered.filter((x) => !block(task, x))
  const full = !!enabled.length && enabled.every((x) => picked.includes(x.id))
  const hidden = picked.filter((id) => !filtered.some((x) => x.id === id)).length
  const rows = plan(task, chosen, data, draft, agents, sent, Date.now())
  const available = affected(rows),
    ready = available.filter((r) => !excluded.has(r.key))
  const shared = ready.filter((r) => (r.target.groups?.length ?? 0) > 1)
  const wake = exposure(ready)
  const n = ready.length
  const unit = units[task]
  const first = ready[0]
  const setDraft = (p: Partial<Draft>) => set((prev) => ({ ...prev, ...p }))
  const close = () => show(null)
  const dismiss = () => {
    if (!locked.current) {
      if (history.length || saved.length || draft.text.trim()) show({ kind: 'exit' })
      else onClose()
    }
  }
  const reset = (next: Task, ids: string[] = [], text = '') => {
    if (locked.current) return
    close()
    setTask(next)
    set({ ...emptyDraft(), text })
    pick(ids)
    search('')
    choose('')
    focus(false)
    exclude(new Set())
    refresh((v) => v + 1)
  }
  const switchRule = (next: Task) => {
    if (next === task) return
    if (next === 'files' || task === 'files')
      reset(
        next,
        picked.filter((id) => groups.some((g) => g.id === id && !block(next, g))),
      )
    else {
      setTask(next)
      exclude(new Set())
    }
  }
  const preview = (review: ReviewState) => show({ kind: 'review', review })
  const collect = (trial: boolean) => preview({ task, rows, trial })
  const run = async (review: ReviewState, items: Row[]) => {
    if (locked.current || !items.length || !port.current()) return
    locked.current = true
    cancel.current = false
    stop(false)
    close()
    const before = freeze(items, new Set())
    const job: Run = {
      id: ++seq.current,
      task: review.task,
      rows: before,
      excludedCount: review.trial ? 0 : review.rows.length - items.length,
      when: new Date().toLocaleTimeString(),
      restore: !!review.restore,
      trial: !!review.trial,
      results: [],
    }
    // Preserve the reviewed before/after images before the first mutation. Never persist message bodies.
    record((old) => [{ ...job }, ...old].slice(0, 30))
    const results: Result[] = []
    progress('正在处理 0 / ' + before.length)
    try {
      await execute(
        port,
        before,
        (r) => {
          results.push(r)
          if (alive.current) progress('正在处理 ' + results.length + ' / ' + before.length)
        },
        () => cancel.current || !alive.current,
      )
      if (!alive.current) return
      const finished = { ...job, results }
      record((old) => [finished, ...old.filter((h) => h.id !== job.id)])
      mark((prev) => {
        const next = new Set(prev)
        for (const r of results)
          if (r.action.kind === 'message' && (r.status === 'done' || r.status === 'unknown')) {
            next.add(messageKey(r.target, r.action.body, r.action.mention))
          }
        return next
      })
      refresh((v) => v + 1)
      show({ kind: 'result', run: finished })
    } finally {
      locked.current = false
      if (alive.current) progress('')
    }
  }
  const showSet = () => {
    nameSet('')
    show({ kind: 'sets' })
  }
  const fileMode = task === 'files'
  const active = messaging ? 'groups' : agentMode ? 'models' : 'append'
  const risk = fileMode || task === 'replace'
  const review = view?.kind === 'review' ? view.review : null
  const prior = view?.kind === 'result' ? view.run : null
  const mainTitle = agentMode ? 'Agent' : '群聊'
  const toggle = (id: string) => pick((prev) => (prev.includes(id) ? prev.filter((k) => k !== id) : [...prev, id]))
  return (
    <dialog
      className="gb gb-app"
      ref={root}
      aria-label="批量管理"
      onCancel={(e) => {
        e.preventDefault()
        if (!locked.current && !view) dismiss()
      }}
    >
      <fieldset disabled={!!busy} className="gb-layout">
        <header className="gb-nav">
          <h2>
            <Layers size={18} />
            批量管理
          </h2>
          <nav>
            {tabs.map(([id, title, Icon]) => (
              <button
                key={id}
                aria-pressed={active === id}
                onClick={() => {
                  if (active !== id) reset(id)
                }}
              >
                <Icon size={16} />
                {title}
              </button>
            ))}
          </nav>
          <button className="gb-records" onClick={() => show({ kind: 'history' })} aria-label="操作记录">
            <History size={17} />
            <span>操作记录{history.length ? ' · ' + history.length : ''}</span>
          </button>
          <button aria-label="关闭批量管理" title="关闭，清除本窗口的快照" onClick={dismiss}>
            <X size={19} />
          </button>
        </header>
        <aside className="gb-pick">
          <div className="gb-header">
            <strong>
              选择{agentMode ? ' ' : ''}
              {mainTitle}
            </strong>
            <button onClick={showSet}>常用选择</button>
          </div>
          {messaging && (
            <div className="gb-switch">
              {(['groups', 'agents'] as const).map((k) => (
                <button
                  key={k}
                  aria-pressed={task === k}
                  onClick={() => {
                    if (task !== k) reset(k, [], draft.text)
                  }}
                >
                  {titles[k]}
                </button>
              ))}
            </div>
          )}
          <label className="gb-search">
            <Search size={16} />
            <input
              type="search"
              aria-label="搜索对象"
              placeholder={'搜索' + mainTitle + '、编号或引擎'}
              value={filter}
              onChange={(e) => search(e.target.value)}
            />
          </label>
          {agentMode && (
            <select aria-label="按群筛选" value={scope} onChange={(e) => choose(e.target.value)}>
              <option value="">全部群中的自有 Agent</option>
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {nameOf(g)}
                </option>
              ))}
            </select>
          )}
          <div className="gb-flex gb-check">
            <label className="gb-grow">
              <input
                type="checkbox"
                checked={full}
                disabled={!enabled.length}
                ref={(el) => {
                  if (el) el.indeterminate = !full && enabled.some((x) => picked.includes(x.id))
                }}
                onChange={() =>
                  pick((prev) =>
                    full
                      ? prev.filter((id) => !enabled.some((x) => x.id === id))
                      : [...new Set([...prev, ...enabled.map((x) => x.id)])],
                  )
                }
              />
              全选当前 {enabled.length} 项
            </label>
            <button aria-pressed={only} onClick={() => focus(!only)}>
              {only ? '显示全部' : '只看已选'}
            </button>
          </div>
          <div className="gb-scroll gb-list">
            {filtered.map((x) => {
              const checked = picked.includes(x.id),
                reason = block(task, x)
              const info =
                x.key === 'group'
                  ? x.role
                    ? role[x.role]
                    : '角色未知'
                  : [x.engine || '读取中', x.groups?.length + ' 个群'].join(' · ')
              return (
                <label
                  key={x.id}
                  className={'gb-row ' + (checked ? 'selected' : '') + (reason && !checked ? ' locked' : '')}
                >
                  <input
                    type="checkbox"
                    aria-label={nameOf(x)}
                    checked={checked}
                    disabled={!!reason && !checked}
                    onChange={() => toggle(x.id)}
                  />
                  <Face target={x} />
                  <div className="gb-grow">
                    <strong>{x.name}</strong>
                    <small>
                      {info} · {x.number ?? x.id.slice(-8)}
                    </small>
                  </div>
                  {reason && <small>{reason}</small>}
                </label>
              )
            })}
            {!filtered.length && <p>暂无匹配对象</p>}
          </div>
          <div className="gb-foot">
            <span className="gb-grow">
              已选 <b>{chosen.length}</b>
              {hidden > 0 ? ' · 隐藏 ' + hidden : ''}
            </span>
            <button
              onClick={() => {
                pick([])
                focus(false)
              }}
            >
              清空
            </button>
            <button onClick={showSet}>保存组合</button>
          </div>
        </aside>
        <main className="gb-scroll gb-form">
          <div className="gb-header">
            <h2>{messaging ? '编写消息' : agentMode ? '配置模型' : '管理群聊'}</h2>
            {!messaging && (
              <button title="重新读取当前所选对象" onClick={() => refresh((v) => v + 1)}>
                <RefreshCw size={15} />
                刷新
              </button>
            )}
          </div>
          {notice && (
            <div role="status" className="gb-note amber">
              {notice}
            </div>
          )}
          {active === 'append' && (
            <div className="gb-switch">
              <button
                aria-pressed={!fileMode}
                onClick={() => {
                  if (fileMode) switchRule('append')
                }}
              >
                <Folder size={16} />
                协作规则
              </button>
              <button aria-pressed={fileMode} onClick={() => switchRule('files')}>
                <Trash size={16} />
                删除群文件
              </button>
            </div>
          )}
          {(task === 'append' || task === 'replace') && (
            <>
              <div className="gb-radio">
                {(['append', 'replace'] as const).map((k) => (
                  <label key={k}>
                    <input type="radio" name="operation" checked={task === k} onChange={() => switchRule(k)} />
                    {k === 'append' ? '追加到末尾' : '覆盖全文'}
                  </label>
                ))}
              </div>
              {risk && (
                <div className="gb-note red">
                  <AlertTriangle size={16} />
                  将替换所选群的全部原规则，包括其他人写的段落。空白内容不能提交。
                </div>
              )}
            </>
          )}
          {fileMode ? (
            <>
              <label>
                文件路径包含
                <input
                  aria-label="文件路径包含"
                  value={draft.fileName}
                  onChange={(e) => setDraft({ fileName: e.target.value })}
                  placeholder="例如，调试记录"
                />
              </label>
              <div className="gb-pair">
                <label>
                  扩展名
                  <input
                    aria-label="扩展名"
                    value={draft.extension}
                    placeholder="例如 zip"
                    onChange={(e) => setDraft({ extension: e.target.value })}
                  />
                </label>
                <label>
                  上传时间
                  <select
                    aria-label="上传时间"
                    value={draft.age}
                    onChange={(e) => setDraft({ age: Number(e.target.value) })}
                  >
                    {[0, 7, 30, 60, 90].map((d) => (
                      <option key={d} value={d}>
                        {d ? d + ' 天前' : '不限时间'}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {needsFilter && (
                <div className="gb-note amber">请先指定路径、扩展名或上传时间中的至少一项，避免误删整群文件。</div>
              )}
              <div className="gb-note">
                仅限自己上传且有权删除的文件。自动排除目录、应用数据、他人文件和只读文件。预演中可以逐项取消。
              </div>
            </>
          ) : task === 'models' ? (
            <ModelFields targets={chosen} data={data} draft={draft} patch={setDraft} />
          ) : (
            <>
              {task === 'groups' && (
                <>
                  <label className="gb-flex">
                    <input
                      type="checkbox"
                      checked={draft.notify}
                      onChange={(e) => setDraft({ notify: e.target.checked })}
                    />
                    逐群指定要 @ 的 Agent
                  </label>
                  {draft.notify &&
                    chosen.map((x) => (
                      <label key={x.id}>
                        {x.name}
                        <select
                          value={draft.mentions[x.id] ?? ''}
                          onChange={(e) => setDraft({ mentions: { ...draft.mentions, [x.id]: e.target.value } })}
                        >
                          <option value="">请选择，未指定会跳过</option>
                          {agents
                            .filter((a) => !block('agents', a) && a.groups?.includes(x.id))
                            .map((a) => (
                              <option key={a.id} value={a.id}>
                                {nameOf(a)}
                              </option>
                            ))}
                        </select>
                      </label>
                    ))}
                </>
              )}
              {task === 'agents' && (
                <div className="gb-note">通过私聊逐个发送。同一个 Agent 在多个群中只计一次。</div>
              )}
              <label>
                {messaging ? '消息正文' : risk ? '新规则全文' : '新增规则'}
                <textarea
                  aria-label="编辑正文"
                  rows={5}
                  value={draft.text}
                  placeholder={messaging ? '输入消息…' : '输入群协作规则…'}
                  onChange={(e) => setDraft({ text: e.target.value })}
                />
              </label>
              <div className="gb-flex">
                {messaging &&
                  (task === 'agents' ? ['Agent名'] : draft.notify ? ['群名', '负责人'] : ['群名']).map((v) => (
                    <button
                      className="gb-chip"
                      key={v}
                      onClick={() => setDraft({ text: draft.text + '{' + v + '}' })}
                    >
                      + {'{' + v + '}'}
                    </button>
                  ))}
                <small>{draft.text.length} 字</small>
              </div>
              {messaging && (
                <small>
                  {task === 'groups'
                    ? '使用本人身份发送。请使用上面的选择器定向通知，手写 @ 只作为正文。'
                    : '使用本人身份发送，确认后才会发出消息。'}
                </small>
              )}
              {first && (
                <section>
                  <strong>
                    {messaging ? '首条预览' : '规则对比'} · {first.target.name}
                  </strong>
                  {first.action.kind === 'rule' ? (
                    <div className="gb-diff">
                      <div>
                        <small>原规则</small>
                        <p>{first.action.before || '（未设置）'}</p>
                      </div>
                      <div>
                        <small>{risk ? '替换为' : '追加段落'}</small>
                        <p>{draft.text.trim()}</p>
                      </div>
                    </div>
                  ) : (
                    <p className="gb-note">{detail(first)}</p>
                  )}
                </section>
              )}
              {!messaging && !risk && <div className="gb-note">只在原文末尾追加。已有相同段落的群自动跳过。</div>}
            </>
          )}
        </main>
        <aside className="gb-impact">
          <div className="gb-header">
            <h2>影响预览</h2>
            <small>{risk || messaging ? '需输入数量确认' : '预演后确认'}</small>
          </div>
          <div className="gb-stat">
            <span>
              {titles[task]}
              <b>
                {n} <small>{unit}</small>
              </b>
            </span>
            <span>
              {messaging ? '可能响应的 Agent' : '跳过 / 保留'}
              <b>{messaging ? (wake.missing ? '待核' : wake.count) : rows.length - n}</b>
            </span>
          </div>
          {loading && <small role="status">正在读取所选对象…</small>}
          {risk && (
            <div className="gb-note red">
              {fileMode ? '删除后无法从此处恢复，请核对同名文件。' : '请核对每个群的原规则。覆盖前保留快照。'}
            </div>
          )}
          {messaging && (
            <div className="gb-note amber">
              {!n
                ? '请选择接收对象并填写消息。'
                : wake.missing
                  ? '有 ' + wake.missing + ' 个群的监听情况未知。群内 Agent 可能响应。'
                  : '按' +
                    (agentMode ? '私聊对象' : '指定对象及主动监听成员') +
                    '去重，约 ' +
                    wake.count +
                    ' 个 Agent 可能响应，跨群可多次消耗额度。'}
            </div>
          )}
          {task === 'models' && !!shared.length && (
            <div className="gb-note amber">
              {shared.length} 个 Agent 跨群共用。
              <button onClick={() => pick(picked.filter((id) => !shared.some((r) => r.target.id === id)))}>
                排除跨群项
              </button>
            </div>
          )}
          <div className="gb-scroll gb-outcome">
            {!rows.length && <p>{needsFilter ? '请指定筛选条件。' : '勾选左侧对象后，在这里逐项查看变更。'}</p>}
            {rows.map((r) => (
              <div className="gb-row" key={r.key}>
                <Face target={r.target} />
                <div className="gb-grow">
                  <strong>{r.target.name}</strong>
                  <small>{r.skip || (excluded.has(r.key) ? '已保留 · ' : '') + detail(r)}</small>
                </div>
                {r.skip && <em>跳过</em>}
              </div>
            ))}
          </div>
          <div className="gb-end">
            <button
              className={'gb-primary ' + (risk ? 'danger' : '')}
              disabled={loading || (!n && !(fileMode && available.length)) || !port.current()}
              onClick={() => collect(messaging && n > 1)}
            >
              {messaging && n > 1
                ? '先试发 1 条'
                : !n && available.length
                  ? '调整保留项'
                  : '预演' + titles[task] + ' · ' + n}
            </button>
            {messaging && n > 1 && <button onClick={() => collect(false)}>直接预演全部 {n} 条</button>}
            <small>记录与恢复快照仅在本窗口内保留，最多 30 批。</small>
          </div>
        </aside>
      </fieldset>
      {!!busy && (
        <div className="gb-busy" role="status">
          <strong>{busy}</strong>
          <button
            className="gb-secondary"
            disabled={stopping}
            onClick={() => {
              cancel.current = true
              stop(true)
            }}
          >
            {stopping ? '等待当前项完成…' : '停止后续操作'}
          </button>
        </div>
      )}
      {view?.kind === 'exit' && (
        <Modal
          title="关闭批量管理"
          close={close}
          footer={
            <>
              <button className="gb-secondary" onClick={close}>
                继续管理
              </button>
              <button className="gb-primary danger" onClick={onClose}>
                清除并关闭
              </button>
            </>
          }
        >
          <p>关闭后将清除本窗口的草稿、常用选择、操作记录与恢复快照，已完成的操作仍然生效。</p>
          {history.length > 0 && <p>如需恢复规则或模型，请先在操作记录中处理。</p>}
        </Modal>
      )}
      {review && (
        <Review
          exportRules={port.exportRules}
          review={review}
          close={close}
          run={(items) => {
            void run(review, items)
          }}
          excluded={review.task === 'files' ? excluded : new Set()}
          toggle={(id) =>
            exclude((prev) => {
              const next = new Set(prev)
              if (!next.delete(id)) next.add(id)
              return next
            })
          }
        />
      )}
      {prior && (
        <ResultView
          run={prior}
          close={close}
          review={preview}
          send={
            prior.id === seq.current
              ? (ids) =>
                  reset(
                    'agents',
                    ids.filter((id) => agents.some((a) => a.id === id && !block('agents', a))),
                  )
              : undefined
          }
          more={prior.id === seq.current && task === prior.task && n ? () => collect(false) : undefined}
        />
      )}
      {view?.kind === 'history' && (
        <Modal
          title="操作记录"
          close={close}
          footer={
            <button className="gb-secondary" onClick={close}>
              关闭
            </button>
          }
        >
          {!history.length && <p>尚未执行操作</p>}
          {history.map((h) => (
            <button className="gb-box" key={h.id} onClick={() => show({ kind: 'result', run: h })}>
              {h.when} · {h.restore ? '恢复配置' : titles[h.task]} · {h.results.length} 项
            </button>
          ))}
        </Modal>
      )}
      {view?.kind === 'sets' && (
        <Modal
          title="常用选择"
          close={close}
          footer={
            <button className="gb-secondary" onClick={close}>
              关闭
            </button>
          }
        >
          <small>在本窗口内保存组合。载入时替换勾选，并跳过不再可操作的对象。</small>
          <div className="gb-flex">
            <input
              placeholder="组合名称"
              aria-label="组合名称"
              value={label}
              onChange={(e) => nameSet(e.target.value)}
            />
            <button
              className="gb-primary"
              disabled={!label.trim() || !chosen.length}
              onClick={() => {
                save([
                  { name: label.trim(), agents: agentMode, ids: chosen.map((x) => x.id) },
                  ...saved.filter((c) => c.agents !== agentMode || c.name !== label.trim()),
                ])
                close()
              }}
            >
              保存当前 {chosen.length} 项
            </button>
          </div>
          {saved
            .filter((c) => c.agents === agentMode)
            .map((c) => (
              <button
                key={c.name}
                className="gb-box"
                onClick={() => {
                  pick(all.filter((x) => c.ids.includes(x.id) && !block(task, x)).map((x) => x.id))
                  search('')
                  focus(false)
                  choose('')
                  close()
                }}
              >
                {c.name} · {c.ids.length} 项
              </button>
            ))}
        </Modal>
      )}
    </dialog>
  )
}
