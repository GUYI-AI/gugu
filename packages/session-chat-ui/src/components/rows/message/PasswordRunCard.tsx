/** @jsxImportSource solid-js */
import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from 'solid-js'
import { passwordRunCodesNotice, passwordRunForeignHosts, passwordRunVisible, requestPasswordItem, type PasswordBetaUi, type PasswordRunResult, type PasswordRunShown } from '@gugu/core/shared/passwordBetaProtocol'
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
const PAD = 16, GAP = 12, FOOT = 32, TILE = 28, LINE = 20, TITLE_LINE = 24, FACT_LINE = 18, CODE_LINES = 10, BOX = 12, BOX_GAP = 8
/** The line numbers' column, and the indent of what wraps (the width of `↪ `), in the code font. */
const GUTTER = 30, INDENT = 16
export const RUN_WIDTH = 600
const SANS = DEFAULT_CONFIG.fonts.sans.join(', '), MONO = DEFAULT_CONFIG.fonts.mono.join(', ')
const TITLE_FONT = `600 16px ${SANS}`, SAY_FONT = `14px ${SANS}`, FACT_FONT = `12px ${SANS}`, CODE_FONT = `12px ${MONO}`
function wrapped(value: string, width: number, font: string) {
  const { softWrapOffsets, visualLineCount } = measureSoftWrap(value, width, font)
  return { value: applySoftWraps(value, softWrapOffsets), lines: visualLineCount }
}
/** Which entry, and which of its values, a variable takes: whole on the card, however long, so it wraps. */
function secretText(secret: PasswordRunShown['secrets'][number], t: ChatTranslator, seen: (text: string) => string) {
  const env = `$${secret.env}`, credential = seen(secret.credential)
  if (!secret.field) return t('transcript.password.runSecret', { env, credential })
  const field = secret.field === 'password' ? t('transcript.password.password') : secret.field === 'account' ? t('transcript.password.account') : seen(secret.field)
  return t('transcript.password.runSecretField', { env, credential, field })
}
/** Every text of the request as the card draws it (`passwordRunVisible`), and what the card warns about: characters shown
 * as codes (named), a command of more than one line, and URL hosts written with non-ASCII letters. */
function runShown(request: PasswordRunShown, t: ChatTranslator) {
  const codes = new Set<string>()
  const visible = (text: string, kind: 'code' | 'words') => { const shown = passwordRunVisible(text, kind); for (const code of shown.codes) codes.add(code); return shown.text }
  const seen = (text: string) => visible(text, 'words')
  // What runs first: its codes lead the notice, ahead of any in the Agent's words.
  const command = visible(request.command, 'code'), cwd = visible(request.cwd, 'code')
  const name = seen(request.name), description = seen(request.description)
  const secrets = request.secrets.map(secret => secretText(secret, t, seen))
  const entries = [...new Map(request.secrets.map(secret => [secret.credentialId, { credentialId: secret.credentialId, credential: seen(secret.credential) }])).values()]
  const lines = request.command.split('\n').length
  const notice = passwordRunCodesNotice([...codes], t)
  const warnings = [
    ...notice ? [notice] : [],
    ...lines > 1 ? [t('transcript.password.runCommandLines', { count: lines })] : [],
    ...passwordRunForeignHosts(request.command).map(host => t('transcript.password.runForeignHost', { host })),
  ]
  return { name, description, command, cwd, secrets, entries, warnings }
}
/** The command as its box draws it: each of its lines, numbered, as the visual lines it wraps into. */
function codeRows(command: string, width: number) {
  return command.split('\n').map((text, index) => ({ number: index + 1, parts: wrapped(text, width - GUTTER - INDENT, CODE_FONT).value.split('\n') }))
}
function runLayout(request: PasswordRunShown, width: number, t: ChatTranslator, open: boolean) {
  const inner = width - PAD * 2 - 2
  const shown = runShown(request, t)
  const title = wrapped(shown.name, inner - TILE - GAP, TITLE_FONT)
  const say = wrapped(shown.description, inner, SAY_FONT)
  const warnings = shown.warnings.map(text => wrapped(text, inner, SAY_FONT))
  // The title's own 2px above and below.
  const head = Math.max(TILE, title.lines * TITLE_LINE + 4)
  let height = 2 + PAD * 2 + head + GAP + say.lines * LINE + GAP + LINE + GAP + FOOT
  for (const warning of warnings) height += warning.lines * LINE + GAP
  const words = { name: shown.name, description: shown.description }
  if (!open) return { title, say, warnings, words, entries: shown.entries, head, more: null, height }
  const where = wrapped(t('transcript.password.runCwd', { cwd: shown.cwd }), inner - BOX * 2, FACT_FONT)
  const secrets = shown.secrets.map(text => wrapped(text, inner - BOX * 2, FACT_FONT))
  // 8: the scrollbar a long command gets, and slack for measured against drawn widths.
  const rows = codeRows(shown.command, inner - BOX * 2 - 8)
  const code = { rows, lines: rows.reduce((sum, row) => sum + row.parts.length, 0) }
  const codeHeight = Math.min(code.lines, CODE_LINES) * LINE
  const long = code.lines > CODE_LINES
  const factLines = secrets.reduce((sum, secret) => sum + secret.lines, 0) + where.lines + (long ? 1 : 0)
  const boxHeight = BOX * 2 + factLines * FACT_LINE + BOX_GAP + codeHeight
  height += GAP + boxHeight
  return { title, say, warnings, words, entries: shown.entries, head, more: { secrets, where, code, codeHeight, boxHeight, long }, height }
}
export const passwordRunCardHeight = (request: PasswordRunShown, width: number, t: ChatTranslator, open: boolean) => runLayout(request, width, t, open).height

const line = { overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap', 'min-width': 0 } as const
// The breaks the layout measured are in the text; the browser may wrap further, never clip.
const wraps = { 'white-space': 'pre-wrap', 'overflow-wrap': 'anywhere', 'overflow-x': 'auto' } as const
/** A command or folder drawn in the order bash reads it: right-to-left letters cannot reorder what is shown. */
const readingOrder = { direction: 'ltr', 'unicode-bidi': 'bidi-override' } as const
/** A code `passwordRunVisible` wrote, red in the command, where it is easy to miss. */
const codeSpans = (text: string) => text.split(/(‹U\+[0-9A-F]+›)/).map(piece => /^‹U\+[0-9A-F]+›$/.test(piece) ? <span data-code-escape style={{ color: 'var(--danger-fg)' }}>{piece}</span> : piece)
/** One drawn line of the command: at least as tall as the layout counts it, never cut. Nothing in a command can be
 * drawn over another line (`passwordRunVisible` shows such characters as codes), so nothing needs clipping. */
const codeLine = { 'min-height': `${LINE}px`, 'line-height': `${LINE}px` } as const
/** A height laid out in px at the default text size, following the person's text scale. */
const scaled = (px: number) => `calc(${px}px * var(--text-scale, 1))`
const textButton = { padding: 0, border: 'none', background: 'transparent', font: 'inherit', cursor: 'pointer' } as const

/**
 * password_run: what an Agent wants to run with saved values, allowed or refused here. With `result` (the delivery that
 * ended it, in the transcript) it shows how it ended; without, it follows the request in this computer's vault.
 * `toggle`: the transcript holds whether the command is shown (its row height follows); elsewhere the card does.
 * Words written on the card go with either answer.
 */
export function PasswordRunCard(props: { request: PasswordRunShown & { requestId?: string; deviceId?: string }; result?: PasswordRunResult; toggle?: { id: string; open: boolean } }) {
  const t = useChatTranslator()
  const [shownHere, setShownHere] = createSignal(false)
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
  // The name and description, in any script with its marks, are clipped to their lines; when that cuts something off
  // (marks stacked high, a larger text size), the card says so and the whole text is in their tooltip.
  let titleText!: HTMLHeadingElement, sayText!: HTMLParagraphElement
  const [cut, setCut] = createSignal(false)
  const measureCut = () => setCut(titleText.scrollHeight > titleText.clientHeight + 1 || sayText.scrollHeight > sayText.clientHeight + 1)
  createEffect(() => { layout(); requestAnimationFrame(measureCut) })
  onMount(() => {
    const seen = () => { if (card.offsetWidth) setWidth(card.offsetWidth); measureCut() }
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
    if (props.result) return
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
  const agent = () => props.request.agentName || t('transcript.password.thisAgent')
  const status = () => {
    const ended = props.result
    if (ended) {
      if (ended.decision === 'allowed') return ended.note ? t('transcript.password.runAllowedWith', { note: ended.note }) : t('transcript.approval.allowed')
      if (ended.decision === 'rejected') return ended.note ? t('transcript.approval.refusedWith', { note: ended.note }) : t('transcript.approval.refused')
      return t(ended.decision === 'expired' ? 'transcript.password.expired' : 'transcript.password.invalidated')
    }
    if (running()) return t('transcript.approval.allowed')
    if (elsewhere()) return t('transcript.password.runElsewhere')
    return read() ? t('transcript.password.ended') : ''
  }
  return <div ref={card} class="gg-ask" role="group" aria-label={props.request.name} data-password-request={props.request.requestId} data-password-run
    style={{ 'min-height': `${layout().height}px`, 'font-family': vars.fontSans }}>
    <div class="gg-ask-head" style={{ 'min-height': `${layout().head}px`, 'flex-shrink': 0 }}>
      <span class="gg-ask-tile"><IconKey /></span>
      <h3 ref={titleText} class="gg-ask-title" title={layout().words.name} style={{ 'white-space': 'pre', 'overflow-wrap': 'normal', height: scaled(layout().title.lines * TITLE_LINE), overflow: 'hidden' }}>{layout().title.value}</h3>
    </div>
    <p ref={sayText} class="gg-ask-say" title={layout().words.description} style={{ height: scaled(layout().say.lines * LINE), overflow: 'hidden', 'flex-shrink': 0, 'white-space': 'pre', 'overflow-wrap': 'normal' }}>{layout().say.value}</p>
    <For each={layout().warnings}>{warning => <p role="alert" style={{ margin: 0, 'min-height': scaled(warning.lines * LINE), 'flex-shrink': 0, 'font-size': scaled(14), 'line-height': scaled(LINE),
      color: 'var(--danger-fg)', ...wraps }}>{warning.value}</p>}</For>
    <Show when={cut()}><p role="alert" style={{ margin: 0, 'flex-shrink': 0, 'font-size': scaled(14), 'line-height': scaled(LINE), color: 'var(--danger-fg)', ...wraps }}>
      {t('transcript.password.runCut')}</p></Show>
    <div style={{ height: `${LINE}px`, display: 'flex', 'justify-content': 'space-between', gap: '12px', 'flex-shrink': 0, 'font-size': '13px', color: 'var(--muted-fg)' }}>
      <span style={line}>{t('transcript.password.runUses')} <For each={layout().entries}>{(secret, index) => <>
        {index() ? t('transcript.password.listSeparator') : ''}<Show when={ui()} fallback={secret.credential}>
          <button type="button" title={t('transcript.password.runOpenEntry')} style={{ ...textButton, color: 'var(--fg)', 'font-weight': 500, 'text-decoration': 'underline', 'text-underline-offset': '3px' }}
            onClick={() => openEntry(secret.credentialId)}>{secret.credential}</button></Show>
      </>}</For></span>
      <button type="button" class="gg-ask-more" style={{ 'align-self': 'auto', 'white-space': 'nowrap' }} aria-expanded={open()} data-collapse-id={props.toggle?.id}
        onClick={() => { if (!props.toggle) setShownHere(value => !value) }}>
        {t(open() ? 'transcript.password.runHide' : 'transcript.password.runShow')}</button>
    </div>
    <Show when={layout().more}>{more => <div style={{ 'min-height': `${more().boxHeight}px`, padding: `${BOX}px`, 'border-radius': '12px', background: 'color-mix(in oklab, var(--fg) 4%, transparent)', 'flex-shrink': 0 }}>
      <div style={{ color: 'var(--muted-fg)', font: FACT_FONT, 'line-height': `${FACT_LINE}px` }}>
        <For each={more().secrets}>{secret => <div style={{ ...wraps, 'min-height': `${secret.lines * FACT_LINE}px` }}>{secret.value}</div>}</For>
        <div style={{ ...wraps, ...readingOrder, 'min-height': `${more().where.lines * FACT_LINE}px` }}>{more().where.value}</div>
        <Show when={more().long}><div style={{ ...line, height: `${FACT_LINE}px`, color: 'var(--fg)' }}>{t('transcript.password.runLines', { count: more().code.lines })}</div></Show>
      </div>
      <pre style={{ ...wraps, ...readingOrder, margin: `${BOX_GAP}px 0 0`, 'min-height': `${more().codeHeight}px`, ...(more().long ? { 'max-height': `${more().codeHeight}px` } : {}),
        'overflow-y': 'auto', font: CODE_FONT, 'line-height': `${LINE}px` }}>
        <For each={more().code.rows}>{row => <div data-code-line={row.number} style={{ display: 'flex' }}>
          <span aria-hidden="true" style={{ flex: 'none', width: `${GUTTER}px`, color: 'var(--muted-fg)', 'user-select': 'none' }}>{row.number}</span>
          <span style={{ 'min-width': 0 }}><For each={row.parts}>{(part, index) => <div data-code-wrap={index() > 0 || undefined} style={codeLine}>
            <Show when={index() > 0}><span aria-hidden="true" style={{ color: 'var(--muted-fg)', 'user-select': 'none' }}>↪ </span></Show>{codeSpans(part)}</div>}</For></span>
        </div>}</For>
      </pre>
    </div>}</Show>
    <div class="gg-ask-foot" style={{ height: `${FOOT}px`, 'flex-shrink': 0 }}>
      <Show when={!props.result && waiting()} fallback={<span class="gg-ask-state" role="status" title={status()} style={line}>{status()}</span>}>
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
