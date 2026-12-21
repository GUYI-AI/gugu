import type { AgentModelSelection as Selection } from '@gugu/core/shared/agentModelSelection'

export type Task = 'append' | 'replace' | 'files' | 'groups' | 'agents' | 'models'
export type Target = {
  id: string
  name: string
  number?: number | null
  key: 'group' | 'agent'
  listeners?: string[]
  role?: 'owner' | 'admin' | 'member' | null
  groups?: string[]
  status?: string
  engine?: string
  device?: string
  canMessage?: boolean
  disabled?: string
}
export interface FileInfo {
  id: string
  path: string
  revision: string
  size: number | null
  created: string
  locked: string
}
export type Choice = { label: string; model: Selection }
export interface Models {
  current: Selection
  choices: Choice[]
  pending: boolean
  issue?: string | null
}
export type Data = { rules?: string; files?: FileInfo[]; models?: Models; error?: string }
export type Command =
  | { kind: 'rule'; before: string; after: string }
  | { kind: 'file'; file: FileInfo }
  | { kind: 'message'; body: string; mention?: string; nonce: string }
  | { kind: 'model'; before: Selection; after: Selection; engine: string; device: string }
export interface Row {
  key: string
  target: Target
  action: Command
  skip?: string
  restoring?: boolean
}
export type Outcome = 'done' | 'pending' | 'failed' | 'skipped' | 'unknown'
export interface Receipt {
  status: Outcome
  detail: string
}
export type Result = Row & Receipt
export type Port = {
  exportRules?: (json: string, name: string) => Promise<{ saved: boolean }>
  current: () => boolean
  read: (task: Task, target: Target) => Promise<Data>
  write: (row: Row) => Promise<Receipt>
}
export type Draft = {
  text: string
  fileName: string
  extension: string
  age: number
  goals: Record<string, string>
  mentions: Record<string, string>
  notify: boolean
}
export const emptyDraft = (): Draft => ({
  text: '',
  fileName: '',
  extension: '',
  age: 0,
  goals: {},
  mentions: {},
  notify: false,
})
export const forAgents = (task: Task) => task === 'models' || task === 'agents'
export const isMessage = (task: Task) => task === 'groups' || task === 'agents'
export const needsNumber = (task: Task) => task === 'replace' || task === 'files' || isMessage(task)
export const modelKey = (m: Selection): string => {
  if (m.source === 'default') return 'default'
  return m.source === 'byok' ? 'byok:' + m.modelId : 'platform:' + m.protocol + ':' + m.modelId
}
export const modelName = (m: Selection): string =>
  m.source === 'default' ? '沿用原配置' : (m.source === 'byok' ? '自有 · ' : '平台 · ') + m.modelId
export const nameOf = (x: Target) => x.name + ' · ' + (x.number ?? x.id.slice(-8))
export const same = (a: Selection, b: Selection) => modelKey(a) === modelKey(b)
export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))

export function block(task: Task, x: Target): string {
  if (forAgents(task) !== (x.key === 'agent')) return '对象类型不符'
  if (x.disabled) return x.disabled
  if ((task === 'append' || task === 'replace') && x.role !== 'owner' && x.role !== 'admin') return '无管理权限'
  if (task === 'models') {
    if (!x.device || !x.engine) return '设备或引擎未就绪'
    if (x.status !== 'idle') return x.status === 'working' ? '正在执行任务' : '设备离线或非空闲'
  }
  if (task === 'agents' && x.canMessage === false) return '无法接收任务'
  return ''
}
export function changeRule(before: string, input: string, replace: boolean) {
  const text = input.trim()
  if (!text) return { after: before, skip: '请先填写规则' }
  const clean = (s: string) => s.trim().replace(/\r\n?/g, '\n')
  if (replace) return { after: text, skip: clean(before) === clean(text) ? '全文相同' : '' }
  if (('\n' + clean(before) + '\n').includes('\n' + clean(text) + '\n')) return { after: before, skip: '段落已存在' }
  return { after: before.trim() ? before.trimEnd() + '\n\n' + text : text, skip: '' }
}
export function fileFilterSet(draft: Draft) {
  return draft.age > 0 || !!draft.fileName.trim() || !!draft.extension.trim().replace(/^\./, '')
}
export function ruleBackup(rows: Row[]) {
  const groups = affected(rows).flatMap(({ target, action }) =>
    action.kind === 'rule'
      ? [{ id: target.id, number: target.number, name: target.name, group_prompt: action.before }]
      : [],
  )
  return JSON.stringify({ version: 1, groups }, null, 2)
}
export function exposure(rows: Row[]) {
  const ids = new Set<string>()
  let missing = 0
  for (const r of affected(rows)) {
    if (r.action.kind !== 'message') continue
    if (r.target.key === 'agent') ids.add(r.target.id)
    else {
      if (r.action.mention) ids.add(r.action.mention)
      if (r.target.listeners) for (const id of r.target.listeners) ids.add(id)
      else missing++
    }
  }
  return { count: ids.size, missing }
}
export function fits(file: FileInfo, draft: Draft, now: number) {
  const path = file.path.toLowerCase()
  const ext = draft.extension.trim().toLowerCase().replace(/^\./, '')
  return (
    path.includes(draft.fileName.trim().toLowerCase()) &&
    (!ext || path.endsWith('.' + ext)) &&
    (!draft.age || Date.parse(file.created) <= now - draft.age * 86400000)
  )
}
export const messageKey = (target: Target, body: string, mention?: string) =>
  JSON.stringify([target.id, body, mention])
export function plan(
  task: Task,
  targets: Target[],
  data: Record<string, Data>,
  draft: Draft,
  agents: Target[],
  sent: Set<string>,
  now: number,
): Row[] {
  if (task === 'files' && !fileFilterSet(draft)) return []
  const unique = new Map(targets.map((x) => [x.id, x]))
  const rows: Row[] = []
  for (const x of unique.values()) {
    const d = data[x.id] ?? {}
    const fail = block(task, x) || d.error
    const push = (action: Command, reason?: string, key = x.id) => {
      rows.push({ key, target: x, action, skip: fail || reason || undefined })
    }
    if (task === 'files') {
      const items = (d.files ?? []).filter((f) => fits(f, draft, now))
      for (const file of items) push({ kind: 'file', file }, file.locked, x.id + '/' + file.id)
      if (!items.length)
        push(
          { kind: 'file', file: { id: '', path: '', revision: '', size: null, created: '', locked: '无可选文件' } },
          d.files ? '无匹配文件' : '待读取文件',
        )
    } else if (task === 'models') {
      const old = d.models?.current ?? { source: 'default' }
      const choice = d.models?.choices.find((c) => modelKey(c.model) === draft.goals[x.engine ?? ''])
      const after = choice?.model ?? old
      push(
        { kind: 'model', before: old, after, device: x.device ?? '', engine: x.engine ?? '' },
        !d.models
          ? '待读取模型'
          : d.models.issue
            ? '设备上次应用失败，先检查单项设置'
            : d.models.pending
              ? '已有待生效变更'
              : !draft.goals[x.engine ?? '']
                ? '未选目标模型'
                : !choice
                  ? '此设备不支持该模型'
                  : same(old, after)
                    ? '保持原模型'
                    : '',
      )
    } else if (task === 'append' || task === 'replace') {
      const before = d.rules ?? ''
      const { after, skip } = changeRule(before, draft.text, task === 'replace')
      push({ kind: 'rule', before, after }, d.rules === undefined ? '待读取规则' : skip)
    } else {
      const person =
        task === 'groups' && draft.notify
          ? agents.find(
              (a) =>
                a.id === draft.mentions[x.id] && a.groups?.includes(x.id) && !a.disabled && a.canMessage !== false,
            )
          : undefined
      const missing = task === 'groups' && draft.notify && !person
      const text = draft.text
        .trim()
        .replace(/\{(群名|Agent名|负责人)\}/g, (literal, k) =>
          task === 'groups'
            ? k === '群名'
              ? x.name
              : k === '负责人' && person
                ? person.name
                : literal
            : k === 'Agent名'
              ? x.name
              : literal,
        )
      const body = (person ? '@' + person.name + ' ' : '') + text
      push(
        { kind: 'message', body, mention: person?.id, nonce: '' },
        missing
          ? '请选择该群要通知的 Agent'
          : !text
            ? '请填写消息'
            : /\{(群名|Agent名|负责人)\}/.test(body)
              ? '未解析的变量'
              : sent.has(messageKey(x, body, person?.id))
                ? '本窗口已尝试发送，见操作记录'
                : '',
      )
    }
  }
  return rows
}

// Freeze one id per delivery. A retry reuses it, even if the first acknowledgement was lost.
export function freeze(rows: Row[], excluded: Set<string>, one?: string): Row[] {
  return rows.map((r) => {
    const skip = r.skip || (excluded.has(r.key) ? '已保留' : one && r.key !== one ? '未试发' : undefined)
    const a = r.action
    return {
      ...r,
      skip,
      action: a.kind === 'message' && !skip && !a.nonce ? { ...a, nonce: crypto.randomUUID() } : a,
    }
  })
}
export const affected = (rows: Row[]) => rows.filter((r) => !r.skip)
export function reversible(r: Result): Row[] {
  if (r.status !== 'done' && !(r.action.kind === 'model' && (r.status === 'pending' || r.status === 'failed')))
    return []
  const a = r.action
  if (a.kind === 'rule') return [{ ...r, action: { ...a, before: a.after, after: a.before } }]
  if (a.kind === 'model') return [{ ...r, action: { ...a, before: a.after, after: a.before } }]
  return []
}

export async function execute(port: Port, rows: Row[], onStep: (result: Result) => void, cancelled: () => boolean) {
  const seen = new Set<string>()
  for (const row of rows) {
    if (row.skip || seen.has(row.key)) continue
    seen.add(row.key)
    let result: Receipt
    if (cancelled() || !port.current()) result = { status: 'skipped', detail: '已停止或账号切换' }
    else {
      try {
        result = await port.write(row)
      } catch (e) {
        result = { status: 'unknown', detail: errorText(e) }
      }
    }
    onStep({ ...row, ...result })
  }
}
export const titles: Record<Task, string> = {
  append: '追加群规则',
  replace: '覆盖群规则',
  files: '删除群文件',
  groups: '发到群聊',
  agents: '发给 Agent',
  models: '切换模型',
}
export const units: Record<Task, string> = {
  append: '个群',
  replace: '个群',
  files: '个文件',
  groups: '条消息',
  agents: '条消息',
  models: '个 Agent',
}
export const sizeOf = (n: number | null) =>
  n == null
    ? '大小未知'
    : n < 1024
      ? n + ' B'
      : n < 1048576
        ? (n / 1024).toFixed(1) + ' KB'
        : (n / 1048576).toFixed(1) + ' MB'
export interface Run {
  task: Task
  rows: Row[]
  results: Result[]
  excludedCount: number
  restore: boolean
  trial: boolean
  when: string
  id: number
}
export function detail(r: Row) {
  const a = r.action
  if (a.kind === 'file') return a.file.path || '群文件'
  if (a.kind === 'model') return modelName(a.before) + ' → ' + modelName(a.after)
  if (a.kind === 'rule') return a.before.length + ' → ' + a.after.length + ' 字'
  return a.body
}
