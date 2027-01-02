/** @jsxImportSource solid-js */
import { createMemo, createSignal, For, onCleanup, onMount, Show } from 'solid-js'
import { PASSWORD_RUN_CODE, passwordRunCodesNotice, passwordRunVisible, requestPasswordItem, type PasswordBetaUi, type PasswordRunResult, type PasswordRunShown } from '@gugu/core/shared/passwordBetaProtocol'
import '@gugu/session-shared/ask-card.css'
import { DEFAULT_CONFIG } from '@session-chat/core/config'
import { applySoftWraps, measureSoftWrap } from '@session-chat/core/measure/soft-wrap'
import { vars } from '@session-chat/styles/theme.css'
import { useChatTranslator, type ChatTranslator } from '@session-chat/localization'

/** `key-linear`, the same glyph as `KeyRound` in `@gugu/session-ui` (this package cannot import that one). */
export const IconKey = () => <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.5">
  <path stroke-linejoin="round" d="M15.68 14.587c3.49 0 6.32-2.818 6.32-6.294S19.17 2 15.68 2S9.363 4.818 9.363 8.293c0 1.61.734 2.781.734 2.781l-7.642 7.61c-.343.342-.823 1.23 0 2.05l.882.878c.343.293 1.205.703 1.91 0l1.03-1.024c1.028 1.024 2.204.439 2.645-.147c.734-1.024-.147-2.049-.147-2.049l.294-.293c1.41 1.406 2.645.586 3.086 0c.735-1.024 0-2.049 0-2.049c-.294-.585-.882-.585-.147-1.317l.882-.878c.705.585 2.155.732 2.792.732Z" />
  <path d="M17.885 8.294a2.2 2.2 0 0 1-2.204 2.195a2.2 2.2 0 0 1-2.204-2.195a2.2 2.2 0 0 1 2.204-2.196a2.2 2.2 0 0 1 2.204 2.196Z" /></g></svg>

// The card is the shared ask card (`ask-card.css`) and is laid out here before it is drawn, with the same fonts and
// breaks, so the transcript knows its height from how wide it is and whether the command is shown. One geometry from
// asking to answered: only the last row changes. A command past `CODE_LINES` scrolls in its box, and the box says how
// many lines it has. Nothing is ever cut off sideways: what does not fit wraps. Each line of the command has its number;
// what wraps from it goes on under ↪ and no number, so a wrapped line never looks like a new one, nor a new one like a
// wrapped one.
const PAD = 16, GAP = 12, FOOT = 32, FOOT_PAD = 12, TILE = 28, LINE = 20, TITLE_LINE = 24, FACT_LINE = 18, CODE_LINES = 10, BOX = 12, BOX_GAP = 8
/** The line numbers' column, and the indent of what wraps (the width of `↪ `), in the code font. The folder keeps the
 * same room free at the end of its lines, for the mark of a hung space. */
const GUTTER = 30, INDENT = 16
export const RUN_WIDTH = 600
const SANS = DEFAULT_CONFIG.fonts.sans.join(', '), MONO = DEFAULT_CONFIG.fonts.mono.join(', ')
/** What the texts are measured in. They are drawn with `font-size` and `font-family`: a `font` set later than the line
 * height or the ligatures would undo them. */
const FACT_FONT = `12px ${SANS}`, CODE_FONT = `12px ${MONO}`
/** The person's text size, the one number `ask-card.css` scales by (the phone's system size; 1 elsewhere). */
const textScale = () => typeof document === 'undefined' ? 1 : Number(document.documentElement.style.getPropertyValue('--text-scale')) || 1
/** A text with the line breaks it was measured with, which are the ones drawn: a browser breaks CJK punctuation and
 * quotes elsewhere, and the card would be taller than its place in the transcript. */
const broken = (value: string, width: number, font: string) => applySoftWraps(value, measureSoftWrap(value, width, font).softWrapOffsets)
const linesIn = (text: string) => text.split('\n').length
/** Which entry, and which of its values, a variable takes: whole on the card, however long, so it wraps. */
function secretText(secret: PasswordRunShown['secrets'][number], t: ChatTranslator, seen: (text: string) => string) {
  const env = `$${secret.env}`, credential = seen(secret.credential)
  if (!secret.field) return t('transcript.password.runSecret', { env, credential })
  const field = secret.field === 'password' ? t('transcript.password.password') : secret.field === 'account' ? t('transcript.password.account') : seen(secret.field)
  return t('transcript.password.runSecretField', { env, credential, field })
}
/** Every text of the request as the card draws it (`passwordRunVisible`), and what the card warns about: characters shown
 * as codes (named), and a command of more than one line. */
function runShown(request: PasswordRunShown, t: ChatTranslator) {
  const codes = new Set<string>()
  const visible = (text: string, kind: Parameters<typeof passwordRunVisible>[1]) => { const shown = passwordRunVisible(text, kind); for (const code of shown.codes) codes.add(code); return shown.text }
  const seen = (text: string) => visible(text, 'words')
  // What runs first: its codes lead the notice, ahead of any in the Agent's words.
  const command = visible(request.command, 'code'), cwd = visible(request.cwd, 'folder')
  const name = seen(request.name), description = seen(request.description)
  const secrets = request.secrets.map(secret => secretText(secret, t, seen))
  const entries = [...new Map(request.secrets.map(secret => [secret.credentialId, { credentialId: secret.credentialId, credential: seen(secret.credential) }])).values()]
  const lines = request.command.split('\n').length
  const notice = passwordRunCodesNotice([...codes], t)
  const warnings = [
    ...notice ? [notice] : [],
    ...lines > 1 ? [t('transcript.password.runCommandLines', { count: lines })] : [],
  ]
  return { name, description, command, cwd, secrets, entries, warnings }
}
type Line = { pieces: { text: string; code: boolean }[]; hung: string; marks: string }
/** A text as the lines it wraps into, each in pieces: a code `passwordRunVisible` wrote is red, where it is easy to miss,
 * also when it wraps. `hung`: the spaces at a line's end, wrapped there or ended there, past `from`. Nothing shows them,
 * and each can change what runs, so each has a mark: one beside the line, where there is room for one, or all of them on
 * lines of their own. */
function brokenLines(text: string, width: number, font: string, from = 0): Line[] {
  const { softWrapOffsets } = measureSoftWrap(text, width, font)
  const lines: Line[] = [{ pieces: [], hung: '', marks: '' }]
  applySoftWraps(text, softWrapOffsets).split(PASSWORD_RUN_CODE).forEach((piece, place) =>
    piece.split('\n').forEach((text, line) => { if (line) lines.push({ pieces: [], hung: '', marks: '' }); lines.at(-1)!.pieces.push({ text, code: place % 2 === 1 }) }))
  return lines.flatMap((line, at) => {
    const last = line.pieces.at(-1)!, shown = last.text.replace(/ +$/, '')
    if ((softWrapOffsets[at] ?? text.length) <= from || shown === last.text) return [line]
    line.hung = last.text.slice(shown.length)
    last.text = shown
    if (line.hung.length === 1) return [{ ...line, marks: '␣' }]
    return [line, ...broken('␣'.repeat(line.hung.length), width, font).split('\n').map(marks => ({ pieces: [], hung: '', marks }))]
  })
}
function runLayout(request: PasswordRunShown, width: number, t: ChatTranslator, open: boolean) {
  const inner = width - PAD * 2 - 2, scale = textScale()
  const shown = runShown(request, t)
  const sayFont = `${14 * scale}px ${SANS}`, line = LINE * scale
  // The title's own 2px above and below.
  const title = broken(shown.name, inner - TILE - GAP, `600 ${16 * scale}px ${SANS}`), description = broken(shown.description, inner, sayFont)
  const warnings = shown.warnings.map(warning => broken(warning, inner, sayFont)), secrets = shown.secrets.map(secret => broken(secret, inner - BOX * 2, FACT_FONT))
  // A line of its own for each entry, whole also while the command is folded: which keys go in is what is being allowed.
  const entries = shown.entries.map(entry => ({ ...entry, credential: broken(entry.credential, inner, `500 ${13 * scale}px ${SANS}`) }))
  const drawn = { ...shown, title, description, warnings, secrets, entries }
  const head = Math.max(TILE, linesIn(title) * TITLE_LINE * scale + 4)
  let height = 2 + PAD * 2 + head + GAP + linesIn(description) * line + GAP + line + GAP + FOOT_PAD + line
  for (const warning of warnings) height += linesIn(warning) * line + GAP
  for (const entry of entries) height += linesIn(entry.credential) * line
  if (!open) return { ...drawn, more: null, height }
  const runsIn = t('transcript.password.runCwd', { cwd: shown.cwd }), where = brokenLines(runsIn, inner - BOX * 2 - INDENT, FACT_FONT, runsIn.indexOf(shown.cwd))
  // 8: the scrollbar a long command gets, and slack for measured against drawn widths.
  const rows = shown.command.split('\n').map(text => brokenLines(text, inner - BOX * 2 - 8 - GUTTER - INDENT, CODE_FONT))
  const code = { rows, lines: rows.reduce((sum, row) => sum + row.length, 0) }
  const codeHeight = Math.min(code.lines, CODE_LINES) * LINE
  const long = code.lines > CODE_LINES
  const factLines = secrets.reduce((sum, secret) => sum + linesIn(secret), where.length) + (long ? 1 : 0)
  height += GAP + BOX * 2 + factLines * FACT_LINE + BOX_GAP + codeHeight
  return { ...drawn, more: { where, code, codeHeight, long }, height }
}
export const passwordRunCardHeight = (request: PasswordRunShown, width: number, t: ChatTranslator, open: boolean) => runLayout(request, width, t, open).height

const line = { overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap', 'min-width': 0 } as const
// Every text on the card wraps and is as tall as it needs: nothing is cut off.
const wraps = { 'white-space': 'pre-wrap', 'overflow-wrap': 'anywhere', 'overflow-x': 'auto' } as const
/** A command or folder drawn in the order bash reads it: right-to-left letters cannot reorder what is shown. */
const readingOrder = { direction: 'ltr', 'unicode-bidi': 'bidi-override' } as const
/** One drawn line of the command: at least as tall as the layout counts it, never cut. Nothing in a command can be
 * drawn over another line (`passwordRunVisible` shows such characters as codes), so nothing needs clipping. */
const codeLine = { 'min-height': `${LINE}px`, 'line-height': `${LINE}px` } as const
/** Drawn beside a text, not part of it: not read out, not copied. */
const aside = { color: 'var(--muted-fg)', 'user-select': 'none' } as const
/** One of `brokenLines`. The marks of hung spaces take no room, as the spaces take none. */
const BrokenLine = (props: { line: Line }) => <>
  <For each={props.line.pieces}>{piece => piece.code ? <span data-code-escape style={{ color: 'var(--danger-fg)' }}>{piece.text}</span> : piece.text}</For>
  <Show when={props.line.marks}><span aria-hidden="true" data-hung-space style={{ ...aside, position: 'absolute', 'white-space': 'pre' }}>{props.line.marks}</span></Show>{props.line.hung}
</>
/** Marks stacked on a letter may draw past their lines; that ink is clipped. The box is as tall as its text, so the text
 * itself never is. */
const words = { ...wraps, 'text-wrap': 'wrap', overflow: 'hidden', 'flex-shrink': 0 } as const
/** A size in px at the default text size, following the person's text scale. */
const scaled = (px: number) => `calc(${px}px * var(--text-scale, 1))`
const textButton = { padding: 0, border: 'none', background: 'transparent', font: 'inherit', cursor: 'pointer' } as const

/** The height a card may grow to above a composer: a running one here, and whatever a phone's session page asks there. */
export const ABOVE_COMPOSER_ROOM = '60dvh'

/**
 * password_run: what an Agent wants to run with saved values, allowed or refused here. With `result` (the delivery that
 * ended it, in the transcript) it shows how it ended; without, it follows the request in this computer's vault.
 * `onRefuse`: drawn where the vault is not (a phone, another computer), it can only be turned down from here.
 * The command is shown until folded. `toggle`: the transcript holds that (its row height follows); elsewhere the card does.
 * Words written on the card go with either answer.
 */
export function PasswordRunCard(props: { request: PasswordRunShown & { requestId?: string; deviceId?: string; running?: true }; result?: PasswordRunResult; toggle?: { id: string; open: boolean }; onRefuse?: () => Promise<unknown> }) {
  const t = useChatTranslator()
  const [shownHere, setShownHere] = createSignal(true)
  const open = () => props.toggle ? props.toggle.open : shownHere()
  // One name per saved entry, however many variables it fills; a link only where there is a vault to open.
  const openEntry = (credentialId: string) => {
    requestPasswordItem(credentialId)
    window.dispatchEvent(new CustomEvent('__open_settings', { detail: { section: 'passwords' } }))
  }
  let card!: HTMLDivElement
  const [width, setWidth] = createSignal(RUN_WIDTH)
  const layout = createMemo(() => runLayout(props.request, width(), t, open()))
  const [elsewhere, setElsewhere] = createSignal(false)
  onMount(() => {
    const seen = () => { if (card.offsetWidth) setWidth(card.offsetWidth) }
    seen()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(seen)
    observer.observe(card)
    onCleanup(() => observer.disconnect())
  })
  const [waiting, setWaiting] = createSignal(false)
  const [running, setRunning] = createSignal(false)
  const [read, setRead] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  const [note, setNote] = createSignal('')
  const [failed, setFailed] = createSignal(false)
  const ui = () => (window as unknown as { passwordVaultBeta?: PasswordBetaUi }).passwordVaultBeta
  const refresh = async () => {
    try {
      const reply = await ui()?.invoke({ type: 'snapshot' })
      if (!reply?.ok) return
      setElsewhere(!!reply.snapshot.deviceId && !!props.request.deviceId && reply.snapshot.deviceId !== props.request.deviceId)
      setWaiting(!!reply.snapshot.runs?.some(value => value.requestId === props.request.requestId))
      setRunning(!!reply.snapshot.outcomes?.some(value => value.requestId === props.request.requestId))
      setRead(true)
    } catch { setFailed(true) }
  }
  onMount(() => {
    if (props.result || props.onRefuse) return
    void refresh()
    const close = ui()?.subscribe(() => { void refresh() })
    onCleanup(() => close?.())
  })
  const decide = async (decision: 'allow_once' | 'reject') => {
    if (busy()) return
    setBusy(true); setFailed(false)
    try {
      const reply = await ui()?.invoke({ type: 'decide', requestId: props.request.requestId!, decision, ...(note().trim() ? { note: note().trim() } : {}) })
      if (reply?.ok) await refresh()
      else setFailed(true)
    } catch { setFailed(true) }
    setBusy(false)
  }
  const refuse = async () => {
    setBusy(true)
    await props.onRefuse!()
    setBusy(false)
  }
  const agent = () => props.request.agentName || t('transcript.password.thisAgent')
  const status = () => {
    const ended = props.result
    if (ended) {
      if (ended.decision === 'allowed') {
        const allowed = ended.note ? t('transcript.password.runAllowedWith', { note: ended.note }) : t('transcript.approval.allowed')
        // How it went is first on the line: a long note is cut short at its end.
        const went = ended.notRun ? t('transcript.password.runNotRun') : ended.ran && t(ended.ran === 'failed' ? 'transcript.failedPhase' : 'transcript.completed')
        return went ? `${went} · ${allowed}` : allowed
      }
      if (ended.decision === 'rejected') return ended.note ? t('transcript.approval.refusedWith', { note: ended.note }) : t('transcript.approval.refused')
      return t(ended.decision === 'expired' ? 'transcript.password.expired' : 'transcript.password.invalidated')
    }
    if (running() || props.request.running) return t('transcript.running')
    if (elsewhere() || props.onRefuse) return t('transcript.password.runElsewhere')
    return read() ? t('transcript.password.ended') : ''
  }
  return <div ref={card} class="gg-ask" role="group" aria-label={layout().name} data-password-request={props.request.requestId} data-password-run data-phone={props.onRefuse ? true : undefined}
    // @@@running-card-fits - a running card sits above the composer: it is no taller than the room there, so it is seen
    // whole. Its command gives way first, down to one line; then the box around the command scrolls.
    style={{ 'font-family': vars.fontSans, ...(props.request.running ? { 'max-height': ABOVE_COMPOSER_ROOM, 'overflow-y': 'auto' } : { 'min-height': `${layout().height}px` }) }}>
    <div class="gg-ask-head" style={{ 'flex-shrink': 0 }}>
      <span class="gg-ask-tile"><IconKey /></span>
      <h3 class="gg-ask-title" style={{ ...words, 'flex-shrink': 1 }}>{layout().title}</h3>
    </div>
    <p class="gg-ask-say" style={words}>{layout().description}</p>
    <For each={layout().warnings}>{warning => <p role="alert" style={{ ...words, margin: 0, color: 'var(--danger-fg)' }}>{warning}</p>}</For>
    <div style={{ 'flex-shrink': 0, 'font-size': scaled(13), color: 'var(--muted-fg)' }}>
      <div style={{ height: scaled(LINE), display: 'flex', 'justify-content': 'space-between', gap: '12px' }}>
        <span style={line}>{t('transcript.password.runUses')}</span>
        <button type="button" class="gg-ask-more" style={{ 'align-self': 'auto', 'white-space': 'nowrap' }} aria-expanded={open()} data-collapse-id={props.toggle?.id}
          onClick={() => { if (!props.toggle) setShownHere(value => !value) }}>
          {t(open() ? 'transcript.password.runHide' : 'transcript.password.runShow')}</button>
      </div>
      <For each={layout().entries}>{entry => <div style={{ ...words, color: 'var(--fg)', 'font-weight': 500 }}>
        <Show when={ui()} fallback={entry.credential}>
          <button type="button" title={t('transcript.password.runOpenEntry')} style={{ ...textButton, ...wraps, display: 'block', color: 'inherit', 'text-align': 'start', 'text-decoration': 'underline', 'text-underline-offset': '3px' }}
            onClick={() => openEntry(entry.credentialId)}>{entry.credential}</button></Show>
      </div>}</For>
    </div>
    <Show when={layout().more}>{more => <div style={{ padding: `${BOX}px`, 'border-radius': '12px', background: 'color-mix(in oklab, var(--fg) 4%, transparent)', display: 'flex', 'flex-direction': 'column', 'overflow-y': 'auto' }}>
      <div style={{ color: 'var(--muted-fg)', 'font-size': '12px', 'font-family': SANS, 'line-height': `${FACT_LINE}px` }}>
        <For each={layout().secrets}>{secret => <div style={wraps}>{secret}</div>}</For>
        <div data-run-folder style={{ ...wraps, ...readingOrder }}><For each={more().where}>{line => <div style={{ position: 'relative' }}><BrokenLine line={line} /></div>}</For></div>
        <Show when={more().long}><div style={{ ...line, height: `${FACT_LINE}px`, color: 'var(--fg)' }}>{t('transcript.password.runLines', { count: more().code.lines })}</div></Show>
      </div>
      {/* Not a <pre>: the app draws those in a font of its own, not the one measured here. */}
      <div data-run-command style={{ ...wraps, ...readingOrder, margin: `${BOX_GAP}px 0 0`, 'min-height': `${props.request.running ? LINE : more().codeHeight}px`, ...(more().long ? { 'max-height': `${more().codeHeight}px` } : {}),
        'overflow-y': 'auto', 'font-size': '12px', 'font-family': MONO, 'font-variant-ligatures': 'none', 'line-height': `${LINE}px` }}>
        <For each={more().code.rows}>{(row, at) => <div data-code-line={at() + 1} style={{ display: 'flex' }}>
          <span aria-hidden="true" style={{ ...aside, flex: 'none', width: `${GUTTER}px` }}>{at() + 1}</span>
          <span style={{ 'min-width': 0 }}><For each={row}>{(part, index) => <div data-code-wrap={index() > 0 || undefined} style={{ ...codeLine, position: 'relative' }}>
            <Show when={index() > 0}><span aria-hidden="true" style={aside}>↪ </span></Show><BrokenLine line={part} /></div>}</For></span>
        </div>}</For>
      </div>
    </div>}</Show>
    <div class="gg-ask-foot" style={{ height: `calc(${FOOT_PAD}px + ${LINE}px * var(--text-scale, 1))`, 'flex-shrink': 0 }}>
      <Show when={!props.result && waiting()} fallback={<>
        <span class="gg-ask-state" role="status" title={status()} data-bad={props.result?.ran === 'failed' || undefined} style={line}>{status()}</span>
        <Show when={props.onRefuse && !props.request.running}><div class="gg-ask-answers">
          <button type="button" class="gg-ask-btn" disabled={busy()} onClick={() => void refuse()}>{t('composer.rejectOnce')}</button>
        </div></Show>
      </>}>
        <textarea rows={1} class="gg-ask-word" disabled={busy()} value={note()}
          placeholder={failed() ? t('transcript.password.actionFailed') : t('composer.approvalNotePlaceholder', { agent: agent() })} aria-label={t('composer.approvalNotePlaceholder', { agent: agent() })}
          // One line: the card's height is laid out before it is drawn.
          style={{ 'max-height': `${FOOT}px`, 'overflow-y': 'hidden' }}
          onInput={event => setNote(event.currentTarget.value.replace(/\n/g, ' '))} />
        <div class="gg-ask-answers">
          <button type="button" class="gg-ask-btn" disabled={busy()} onClick={() => void decide('reject')}>{t('composer.rejectOnce')}</button>
          <span class="gg-ask-pill"><button type="button" class="gg-ask-btn" disabled={busy()} onClick={() => void decide('allow_once')}>{t('transcript.password.runAllow')}</button></span>
        </div>
      </Show>
    </div>
  </div>
}
