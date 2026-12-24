// The agent's instructions in its settings: what its owner writes for it, and what else its sessions read.
// The editor, preview, autosave, conflict notice and file rows follow T3 Code's InstructionEditor / InstructionDetail / InstructionList.
// T3 Code, MIT License, Copyright (c) 2026 T3 Tools Inc. (THIRD_PARTY_NOTICES.md)
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { AgentSettingsPaneProps } from './types'
import { agentInstructions, carriedExpert, isUnreachable, saveAgentInstructions, useAgentMachine, type AgentMachine, type CarriedExpert } from '../../lib/agentInstructions'
import { useInstructionFiles, type InstructionFile, type InstructionFiles } from '../../lib/agentInstructionFiles'
import { retryOf, useReplica, type Reading } from '../../lib/replica'
import { useAgentHeaderStatus } from '../../hooks/useAgentHeaderStatusText'
import { Button } from '../ui/Button'
import { SegmentedTabs } from '../ui/SegmentedTabs'
import { Unknown } from '../ui/Unknown'
import { Markdown } from '../markdown/Markdown'
import { useToast } from '../toastContext'
import { useMobileShell } from '../../hooks/useMobileShell'
import { ChevronDown, ChevronLeft, ChevronRight } from '@/lib/icons'
import { showModal } from '@renderer/lib/modal/modal-provider'
import { dirty, instructionsBack, setHeading, settleFile, type Doc } from './instructionsNav'
import './AgentInstructionsPane.css'
import { ReadFailedLine } from '@/components/ui/ReadFailedLine'

/** As the agent's machine takes them (AGENT_INSTRUCTIONS_LIMIT). */
const LIMIT = 8000
/** A project file's limit, as T3's editor has it. */
const FILE_LIMIT = 1_048_576
const AUTOSAVE_MS = 500
type Status = 'idle' | 'saving' | 'saved' | 'failed' | 'conflict'

/** `seen`: the revision the page last read; one that moved on while nothing here is unsaved is taken as it is. */
function useAutosave(doc: Doc, slot: 'own' | 'file', seen?: string) {
  const [text, setText] = useState(() => doc.read().text)
  const [status, setStatus] = useState<Status>('idle')
  // held: every revision this editor started from or saved; a read that lands late with one of them is not news.
  const at = useRef({ rev: doc.read().rev, held: new Set([doc.read().rev]), latest: text, timer: 0 as unknown as ReturnType<typeof setTimeout> | 0, busy: false, stopped: false, bad: false })
  const flush = useCallback(async () => {
    const s = at.current
    clearTimeout(s.timer || undefined); s.timer = 0
    if (s.busy || s.stopped) return
    s.busy = true
    const sent = s.latest
    const result = await doc.save(sent, s.rev)
    s.busy = false; s.bad = !result.ok
    if (result.ok) {
      s.rev = result.rev; s.held.add(result.rev)
      if (s.latest !== sent) { await flush(); return }
      setStatus('saved')
    } else {
      if (result.why === 'conflict') s.stopped = true
      setStatus(result.why)
    }
  }, [doc])
  const change = (next: string) => {
    const s = at.current
    s.latest = next; setText(next)
    if (s.stopped) return
    setStatus('saving'); clearTimeout(s.timer || undefined); s.timer = setTimeout(() => void flush(), AUTOSAVE_MS)
  }
  const settle = useCallback(async () => {
    const s = at.current
    if (s.timer) await flush()
    while (s.busy) await new Promise((done) => setTimeout(done, 30))
    return !s.bad
  }, [flush])
  const resolve = async (keep: boolean) => {
    const s = at.current
    setStatus('saving')
    try { await doc.reload() } catch { setStatus('conflict'); return }
    const now = doc.read()
    s.rev = now.rev; s.held.add(now.rev); s.stopped = s.bad = false
    if (keep) void flush()
    else { s.latest = now.text; setText(now.text); setStatus('idle') }
  }
  useEffect(() => {
    const s = at.current, now = doc.read()
    if (seen === undefined || s.held.has(seen) || now.rev !== seen || s.timer || s.busy || s.stopped || s.bad) return
    s.rev = now.rev; s.held.add(now.rev); s.latest = now.text; setText(now.text); setStatus('idle')
  }, [doc, seen])
  useEffect(() => { dirty[slot] = status === 'failed' || status === 'conflict' }, [status, slot])
  useEffect(() => () => { if (at.current.timer) void flush(); dirty[slot] = false }, [flush, slot])
  return { text, status, change, retry: () => { setStatus('saving'); void flush() }, resolve, settle }
}

/** A path breaks only after a '/', and is shown whole however long. */
const Path = ({ children }: { children: string }) => <>{children.split('/').map((part, i) => <Fragment key={i}>{i > 0 && <>/<wbr /></>}{part}</Fragment>)}</>

type Opened = { file: string } | { expert: CarriedExpert } | null
type Mode = 'edit' | 'preview'
type Editing = ReturnType<typeof useAutosave>

function ModeTabs({ mode, onChange }: { mode: Mode; onChange: (mode: Mode) => void }) {
  const { t } = useTranslation('agents')
  return <SegmentedTabs ariaLabel={t('settings.instructions.mode')} value={mode} onChange={onChange}
    items={[{ value: 'edit', label: t('settings.instructions.edit') }, { value: 'preview', label: t('settings.instructions.preview') }]} />
}

export function AgentInstructionsPane({ agent }: AgentSettingsPaneProps) {
  const { t } = useTranslation('agents')
  const expert = useReplica(carriedExpert, [agent.id])
  const files = useInstructionFiles(agent)
  const mobile = useMobileShell()
  const [mode, setMode] = useState<Mode>('edit')
  const [opened, setOpened] = useState<Opened>(null)
  const file = opened && 'file' in opened && files.state === 'ready' ? files.find(opened.file) : null
  const title = opened && 'expert' in opened ? opened.expert.name : file?.name ?? null
  const back = useCallback(() => {
    const leave = () => { dirty.file = false; setOpened(null) }
    if (dirty.file) askDiscard(t, leave)
    else if (settleFile.current) void settleFile.current().then((ok) => { if (ok) leave() })
    else leave()
    return true
  }, [t])
  useLayoutEffect(() => {
    instructionsBack.current = title ? back : null
    setHeading(title)
    return () => { instructionsBack.current = null; setHeading(null) }
  }, [title, back])

  return (
    <div className="gg-ai" data-testid="agent-instructions" data-mobile={mobile || undefined}>
      {opened && 'expert' in opened && <ExpertPage expert={opened.expert} onBack={back} />}
      {file && files.state === 'ready' && <FilePage key={file.id} file={file} docOf={files.doc} peers={file.peers} onBack={back} />}
      <div className="gg-ai-main" hidden={!!title}>
        <div className="gg-ai-head">
          <div className="gg-ai-title">{!mobile && <h3>{t('settings.instructions.title')}</h3>}<p>{t('settings.instructions.scope')}</p></div>
          <ModeTabs mode={mode} onChange={setMode} />
        </div>
        <div className="gg-ai-card"><OwnCard agent={agent} mode={mode} /></div>
        <h4 className="gg-ai-label">{t('settings.instructions.alsoReads')}</h4>
        <div className="gg-ai-card"><OthersList expert={expert} files={files} onOpen={setOpened} /></div>
      </div>
    </div>
  )
}

/** The owner's own instructions, as their machine has them: there to edit only while it is online. */
function OwnCard({ agent, mode }: { agent: AgentSettingsPaneProps['agent']; mode: Mode }) {
  const { t } = useTranslation('agents')
  const machine = useAgentMachine(agent)
  const own = useReplica(agentInstructions, machine?.online ? [machine.deviceId, machine.here, agent.id] : null)
  const busy = useAgentHeaderStatus(agent.id).tone === 'running'
  if (!agent.device_id) return <OwnNote text={t('settings.instructions.ownNoMachine')} />
  if (machine && (!machine.online || (own.state === 'error' && isUnreachable(own.error)))) return <OwnNote text={t('settings.instructions.ownOffline')} />
  if (machine && own.state === 'value') return <OwnEditor key={agent.id} machine={machine} agentId={agent.id} mode={mode} busy={busy} />
  if (own.state === 'error') return <><div className="gg-ai-note gg-ai-pane"><ReadFailedLine phone={<><span>{t('settings.instructions.readFailed')}</span><Button variant="secondary" size="sm" onClick={retryOf(own)}>{t('settings.instructions.retry')}</Button></>} message={t('settings.instructions.readFailed')} onRetry={retryOf(own)} /></div><div className="gg-ai-foot" /></>
  return <><div className="gg-ai-wait gg-ai-pane"><Unknown className="w-1/3" /><Unknown className="w-2/3" /><Unknown className="w-1/2" /></div><div className="gg-ai-foot" /></>
}

/** Where the editor would be, when there is nothing to edit (no machine, or it is offline: its file is there). */
const OwnNote = ({ text }: { text: string }) => <><p className="gg-ai-note gg-ai-pane">{text}</p><div className="gg-ai-foot" /></>

const askDiscard = (t: (key: string) => string, yes: () => void) => showModal('confirmActionModal', {
  title: t('settings.instructions.discardTitle'), confirmLabel: t('settings.instructions.discard'), variant: 'destructive', onSuccess: yes, onClose: () => {},
})

/** The owner's own instructions: mounted once they are read, so the editor starts from the saved text and its hash. */
function OwnEditor({ machine, agentId, mode, busy }: { machine: AgentMachine; agentId: string; mode: Mode; busy: boolean }) {
  const { t } = useTranslation('agents')
  const args = [machine.deviceId, machine.here, agentId] as const
  const [doc] = useState((): Doc => ({
    read: () => { const now = agentInstructions.peekValue(...args); return { text: now?.text ?? '', rev: now?.hash ?? '' } },
    reload: async () => { await agentInstructions.reread(...args) },
    save: (text, from) => saveAgentInstructions(machine, agentId, text, from),
  }))
  const now = useReplica(agentInstructions, [...args])
  // Saved elsewhere (the phone) while this one is open and clean: it shows theirs.
  const edit = useAutosave(doc, 'own', now.state === 'value' ? now.value.hash : undefined)
  const live = now.state === 'value' && now.value.inEffect
  const effect = live ? t('settings.instructions.inEffect') : busy ? t('settings.instructions.savedWhileRunning') : t('settings.instructions.savedNextTurn')
  return <>
    <TextPane edit={edit} mode={mode} label={t('settings.instructions.title')} limit={LIMIT} placeholder={t('settings.instructions.placeholder')} hardBreaks />
    <Foot edit={edit} limit={LIMIT} what={t('settings.instructions.what')} idle={edit.text !== '' ? effect : null} saved={effect} />
  </>
}

function TextPane({ edit, mode, label, limit, placeholder, hardBreaks }: { edit: Editing; mode: Mode; label: string; limit: number; placeholder?: string; hardBreaks?: boolean }) {
  const { t } = useTranslation('agents')
  const box = useRef<HTMLTextAreaElement>(null)
  // The status line growing or the keyboard rising makes the box shorter: while writing on its last line, follow it down.
  useEffect(() => {
    const n = box.current
    if (!n) return
    let h = n.clientHeight
    const watch = new ResizeObserver(() => {
      if (n.clientHeight < h && n.ownerDocument.activeElement === n && n.scrollHeight - n.scrollTop - h < 24) n.scrollTop = n.scrollHeight
      h = n.clientHeight
    })
    watch.observe(n)
    return () => watch.disconnect()
  }, [mode])
  return mode === 'edit' ? <textarea ref={box} className="gg-ai-pane" aria-label={label} value={edit.text} maxLength={limit} spellCheck={false}
      placeholder={placeholder} onChange={(e) => edit.change(e.target.value)} />
    : <div className="gg-ai-read gg-ai-pane">{edit.text.trim() ? <Markdown content={edit.text} trust="document" hardBreaks={hardBreaks} /> : <p className="gg-ai-quiet">{t('settings.instructions.empty')}</p>}</div>
}

/** The save status line, for the own instructions and a project file alike. */
function Foot({ edit, limit, what, idle, saved }: { edit: Editing; limit: number; what: string; idle: string | null; saved: string }) {
  const { t } = useTranslation('agents')
  const { text, status, retry, resolve } = edit
  return <div className="gg-ai-foot">
    {text.length >= limit * 0.9 && <span className="gg-ai-count" data-over={text.length >= limit || undefined}>{text.length} / {limit}</span>}
    {status === 'failed' ? <><span role="alert" className="gg-ai-warn">{t('settings.instructions.saveFailed')}</span><Button variant="ghost" size="sm" onClick={retry}>{t('settings.instructions.retry')}</Button></>
      : status === 'conflict' ? <><span role="alert" className="gg-ai-warn">{t('settings.instructions.conflict', { what })}</span><span className="gg-ai-acts">
        <Button variant="ghost" size="sm" onClick={() => void resolve(false)}>{t('settings.instructions.useTheirs')}</Button>
        <Button variant="ghost" size="sm" onClick={() => void resolve(true)}>{t('settings.instructions.keepMine')}</Button></span></>
      : status === 'saving' ? <span role="status">{t('settings.instructions.saving')}</span>
      : status === 'saved' ? <span role="status">{saved}</span>
      : idle ? <span>{idle}</span> : null}
  </div>
}

function BackButton({ onBack }: { onBack: () => void }) {
  const { t } = useTranslation('agents')
  return useMobileShell() ? null
    : <Button variant="ghost" size="sm" className="gg-ai-back" onClick={onBack}><ChevronLeft size={16} aria-hidden="true" />{t('settings.instructions.title')}</Button>
}

/** An open file: a project's can be edited (edit, preview and autosave as T3's), a global one only read. */
function FilePage({ file, docOf, peers, onBack }: { file: InstructionFile; docOf: (id: string) => Doc | null; peers: number; onBack: () => void }) {
  const { t } = useTranslation('agents')
  // One document for as long as the file is open: autosave keeps its state against it.
  const [doc] = useState(() => docOf(file.id))
  const mobile = useMobileShell()
  const { toast } = useToast()
  const [mode, setMode] = useState<Mode>('edit')
  const copy = () => void navigator.clipboard.writeText(file.path).then(() => toast(t('settings.instructions.pathCopied'), 'success'))
  return <section className="gg-ai-file" aria-label={t('settings.instructions.fileLabel', { name: file.name })}>
    <div className="gg-ai-head" data-edit={doc ? true : undefined}>
      <BackButton onBack={onBack} />
      <div className="gg-ai-title">{!mobile && <h3>{file.name}</h3>}<p><Path>{file.path.slice(0, -file.name.length - 1)}</Path></p></div>
      <Button variant="secondary" size="sm" onClick={copy}>{t('settings.instructions.copyPath')}</Button>
      {doc && <ModeTabs mode={mode} onChange={setMode} />}
    </div>
    <div className="gg-ai-card gg-ai-file-card">
      {doc ? <FileEditor doc={doc} file={file} mode={mode} peers={peers} />
        : <><div className="gg-ai-read"><Markdown content={file.text} trust="document" /></div><div className="gg-ai-foot"><span>{t('settings.instructions.readOnly')}</span></div></>}
    </div>
  </section>
}

function FileEditor({ doc, file, mode, peers }: { doc: Doc; file: InstructionFile; mode: Mode; peers: number }) {
  const { t } = useTranslation('agents')
  const edit = useAutosave(doc, 'file'), { settle } = edit
  useEffect(() => { settleFile.current = settle; return () => { settleFile.current = null } }, [settle])
  const shared = peers ? t('settings.instructions.sharedWith', { count: peers }) : ''
  return <>
    <TextPane edit={edit} mode={mode} label={file.name} limit={FILE_LIMIT} />
    <Foot edit={edit} limit={FILE_LIMIT} what={t('settings.instructions.whatFile')} idle={shared || null}
      saved={shared ? t('settings.instructions.savedShared', { shared }) : t('settings.instructions.saved')} />
  </>
}

function ExpertPage({ expert, onBack }: { expert: CarriedExpert; onBack: () => void }) {
  const { t } = useTranslation('agents')
  const mobile = useMobileShell()
  return <section className="gg-ai-file" aria-label={t('settings.instructions.expertLabel', { name: expert.name })}>
    <div className="gg-ai-head">
      <BackButton onBack={onBack} />
      <div className="gg-ai-title">{!mobile && <h3>{expert.name}</h3>}<p>{t('settings.instructions.expert')}</p></div>
    </div>
    <div className="gg-ai-card gg-ai-file-card">
      <div className="gg-ai-read"><Markdown content={expert.text} trust="document" /></div><div className="gg-ai-foot"><span>{t('settings.instructions.readOnly')}</span></div>
    </div>
  </section>
}

function OthersList({ expert, files, onOpen }: { expert: Reading<CarriedExpert | null>; files: InstructionFiles; onOpen: (next: Opened) => void }) {
  const { t } = useTranslation('agents')
  const list = <OtherFiles files={files} onOpen={(f) => onOpen({ file: f.id })} />
  const any = files.state === 'ready' && files.project.length + files.sub.length + files.global.length > 0
  const carried = expert.state === 'value' ? expert.value : null
  return <ul className="gg-ai-list">
    {expert.state === 'unknown' ? <li><div className="gg-ai-wait"><Unknown className="w-1/3" /></div></li>
      : expert.state === 'error' ? <li><div className="gg-ai-note"><ReadFailedLine phone={<><span>{t('settings.instructions.expertFailed')}</span><Button variant="secondary" size="sm" onClick={retryOf(expert)}>{t('settings.instructions.retry')}</Button></>} message={t('settings.instructions.expertFailed')} onRetry={retryOf(expert)} /></div></li>
      : carried && <li><Row onClick={() => onOpen({ expert: carried })}><span className="gg-ai-row-text"><b>{t('settings.instructions.expertRow', { name: carried.name })}</b></span><ChevronRight size={16} aria-hidden="true" /></Row></li>}
    {files.state === 'ready' && any ? list : <li>{list}</li>}
  </ul>
}

function OtherFiles({ files, onOpen }: { files: InstructionFiles; onOpen: (file: InstructionFile) => void }) {
  const { t } = useTranslation('agents')
  switch (files.state) {
    case 'loading': return <div className="gg-ai-wait"><Unknown className="w-1/3" /><Unknown className="w-1/2" /></div>
    case 'none': return <p className="gg-ai-note">{t('settings.instructions.noFolder')}</p>
    case 'offline': return <p className="gg-ai-note">{t('settings.instructions.offline')}</p>
    case 'unknown': return <p className="gg-ai-note">{t('settings.instructions.unknownEngine', { engine: files.engine })}</p>
    case 'failed': return <div className="gg-ai-note"><ReadFailedLine phone={<><span>{t('settings.instructions.filesFailed')}</span><Button variant="secondary" size="sm" onClick={files.retry}>{t('settings.instructions.retry')}</Button></>} message={t('settings.instructions.filesFailed')} onRetry={files.retry} /></div>
  }
  if (!files.project.length && !files.sub.length && !files.global.length) return <p className="gg-ai-note">{t('settings.instructions.noFiles')}</p>
  return <>
    {(files.project.length > 0 || files.sub.length > 0) && <li className="gg-ai-group">{t('settings.instructions.project')}</li>}
    {files.project.map((f) => <FileRow key={f.id} file={f} onOpen={onOpen} />)}
    {files.sub.length > 0 && <Subfolders files={files.sub} onOpen={onOpen} />}
    {files.global.length > 0 && <li className="gg-ai-group">{t('settings.instructions.global')}</li>}
    {files.global.map((f) => <FileRow key={f.id} file={f} onOpen={onOpen} />)}
  </>
}

const Row = ({ onClick, expanded, children }: { onClick: () => void; expanded?: boolean; children: ReactNode }) =>
  <Button variant="ghost" size="option" className="gg-ai-row" aria-expanded={expanded} onClick={onClick}>{children}</Button>

function FileRow({ file, onOpen }: { file: InstructionFile; onOpen: (file: InstructionFile) => void }) {
  return <li><Row onClick={() => onOpen(file)}>
    <span className="gg-ai-row-text"><b>{file.name}</b><small><Path>{file.folder}</Path></small></span>
    <ChevronRight size={16} aria-hidden="true" />
  </Row></li>
}

function Subfolders({ files, onOpen }: { files: InstructionFile[]; onOpen: (file: InstructionFile) => void }) {
  const { t } = useTranslation('agents')
  const [open, setOpen] = useState(false)
  return <li data-open={open || undefined}>
    <Row expanded={open} onClick={() => setOpen(!open)}>
      <span className="gg-ai-row-text"><b>{t('settings.instructions.subfolders', { names: [...new Set(files.map((f) => f.name))].join(t('settings.instructions.listJoin')) })}</b>
        <small>{t('settings.instructions.subfoldersNote', { count: files.length })}</small></span>
      {open ? <ChevronDown size={16} aria-hidden="true" /> : <ChevronRight size={16} aria-hidden="true" />}
    </Row>
    {open && <ul className="gg-ai-sub">{files.map((f) => <li key={f.id}>
      <Button variant="ghost" size="option" onClick={() => onOpen(f)}><span><Path>{f.folder}</Path></span><small>{f.name}</small></Button>
    </li>)}</ul>}
  </li>
}
