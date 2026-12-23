/** @jsxImportSource solid-js */
import { createMemo, createSignal, For, onCleanup, onMount, Show } from 'solid-js'
import { requestPasswordFill, requestPasswordItem, type PasswordApproval, type PasswordBetaUi, type PasswordFillOutcome, type PasswordItem, type PasswordRequestView, type PasswordRunResult, type PasswordRunRequest, type PasswordRunShown, type PasswordSaveDraft, type PasswordUiCommand } from '@gugu/core/shared/passwordBetaProtocol'
import { DEFAULT_CONFIG } from '@session-chat/core/config'
import { applySoftWraps, measureSoftWrap } from '@session-chat/core/measure/soft-wrap'
import { vars } from '@session-chat/styles/theme.css'
import { defaultChatTranslator, useChatTranslator, type ChatTranslator } from '@session-chat/localization'
import { passwordField, passwordFieldIcons, passwordIconButton, passwordInput, passwordQuietAction, passwordSplitPart, passwordTip } from './password-request-card.css'

/**
 * Anatomy and measures after assistant-ui Elements 「Permission grant」 / 「Approval card」 (a 20px card, a 28px glyph
 * tile beside title and requester, quiet bullets, pill actions with one filled) and 「Create task」 (borderless
 * filled fields). The list is laid out before it is drawn, so every part has a fixed height and the card's follows
 * from its request.
 */
const PAD = 16, GAP = 14, HEAD = 36, NOTE = 16, NOTE_GAP = 4, FOOT = 32
type Fill = NonNullable<PasswordApproval['fills']>[number]
const fills = (request: PasswordRequestView): Fill[] => request.kind === 'save' || request.kind === 'run' ? [] : request.fills ?? []
/** What the person weighs before allowing; the second flag marks a caution. */
function notes(request: PasswordRequestView, t: ChatTranslator): [string, boolean][] {
  if (request.kind === 'run') return []
  if (request.kind === 'save') return request.maskedAccount ? [[t('transcript.password.noteAccount', { account: request.maskedAccount }), false]] : []
  return [...(request.elsewhere ? [[request.credential ? t('transcript.password.noteElsewhere', { credential: request.credential })
      : t('transcript.password.noteElsewhereUnnamed'), true] as [string, boolean]] : []),
    ...(request.exposed?.length ? [[t('transcript.password.noteExposed', { fields: request.exposed.join(t('transcript.password.listSeparator')) }), true] as [string, boolean]] : [])]
}
/** The canonical names the host gives the vault's own two values (`fillName` in the password vault), also on a typed one. */
const VAULT_NAMES: Readonly<Record<string, 'account' | 'password'>> = { '账号': 'account', '密码': 'password' }
const vaultKey = (entry: { key?: string; name: string }) => entry.key === 'account' || entry.key === 'password' ? entry.key : VAULT_NAMES[entry.name]
/** The account and the password read in the person's language; any other name as written. */
const shownName = (entry: { key?: string; name: string }, t: ChatTranslator) => {
  const key = vaultKey(entry)
  return key === 'account' ? t('transcript.password.account') : key === 'password' ? t('transcript.password.password') : entry.name
}
/** A save request is a form in the chat (assistant-ui 「Elicitation form」): a label over each input, the inputs filled. */
const DESC = 20, HINT_LINE = 16, HINT_LINES = 3, LABEL = 17, LABEL_GAP = 4, INPUT = 28, INPUT_GAP = 10, CHECK = 20, ADD = 20

/** A value of the person's own, added on the card under a name of theirs (「+ 添加一项」): kept with the rest. */
type Extra = { id: string; name: string; value: string; secret: boolean }
/**
 * Per card, outside it: the items the person added and whether 「存到咕咕」 is off. The list measures a card before drawing
 * it and again whenever these change; they also outlive the card leaving the screen. Dropped once the card is answered.
 */
const [extrasStore, setExtrasStore] = createSignal<Record<string, Extra[]>>({})
const [keepOffStore, setKeepOffStore] = createSignal<Record<string, boolean>>({})
const extrasOf = (requestId: string) => extrasStore()[requestId] ?? []
const setExtras = (requestId: string, next: Extra[]) => setExtrasStore(all => ({ ...all, [requestId]: next }))
const dropCard = (requestId: string) => {
  for (const extra of extrasOf(requestId)) extra.value = ''
  setExtrasStore(({ [requestId]: _gone, ...rest }) => rest); setKeepOffStore(({ [requestId]: _gone, ...rest }) => rest)
}
/** Items can be added where values are being kept: a save request, or a card to fill in with 「存到咕咕」 on. */
const addingOf = (request: PasswordRequestView) => request.kind === 'save' || request.kind !== 'run' && storingOf(request) && !!request.remember && !keepOffStore()[request.requestId]
// The added rows; a save card also has 「+ 添加一项」 under them (a card to fill in has it on the 「存到咕咕」 row).
const extrasHeight = (request: PasswordRequestView) => !addingOf(request) ? 0
  : extrasOf(request.requestId).length * (INPUT_GAP + INPUT) + (request.kind === 'save' ? INPUT_GAP + ADD : 0)
/** What the Agent said to enter (`hint`, up to three lines) replaces the vault's line; `help` follows it as a link. */
const descriptionHeight = (request: Extract<PasswordRequestView, { kind: 'save' }>) => request.hint ? HINT_LINE * HINT_LINES : DESC
export function passwordCardHeight(request: PasswordRequestView | PasswordRunShown, width = RUN_WIDTH, t = defaultChatTranslator, open = false): number {
  if (request.kind === 'run') return runLayout(request, width, t, open).height
  if (request.kind === 'save') {
    const inputs = request.inputs?.length ?? 2
    return PAD * 2 + HEAD + GAP + descriptionHeight(request) + GAP + inputs * (LABEL + LABEL_GAP + INPUT) + (inputs - 1) * INPUT_GAP + extrasHeight(request) + GAP + FOOT
  }
  // Only the number of notes counts here, which does not depend on the language.
  const fields = fills(request).length, marks = notes(request, defaultChatTranslator).length
  return PAD * 2 + HEAD
    + (fields ? GAP + fields * (LABEL + LABEL_GAP + INPUT) + (fields - 1) * INPUT_GAP + extrasHeight(request) : 0)
    + (marks ? GAP + marks * NOTE + (marks - 1) * NOTE_GAP : 0)
    + GAP + CHECK
    + GAP + FOOT
}
/** Something on the card is not in the vault yet (typed by the person, or given by the Agent): a card to fill in and keep.
 * Everything saved already: a card to allow this use, once or always. */
function storingOf(request: PasswordRequestView): boolean { return fills(request).some(entry => entry.source !== 'saved') }
const requester = (request: PasswordRequestView, t: ChatTranslator) => [...new Set([request.agentName || t('transcript.password.thisAgent'), request.sessionTitle].filter(Boolean))].join(' / ')
function host(origin: string) { try { return new URL(origin).host } catch { return origin } }
const clip = { overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap', 'min-width': 0 } as const
const tint = (percent: number) => `color-mix(in srgb, ${vars.fg} ${percent}%, transparent)`
const action = { height: `${FOOT}px`, padding: '0 12px', border: 'none', 'border-radius': '999px', font: 'inherit', 'font-size': '12px', 'line-height': '16px', 'font-weight': 500,
  'white-space': 'nowrap', cursor: 'pointer', display: 'inline-flex', 'align-items': 'center', 'box-sizing': 'border-box' } as const
const quiet = { ...action, background: 'transparent', color: vars.fgMuted } as const
const solid = { ...action, background: vars.fg, color: vars.bg } as const
const textButton = { padding: 0, border: 'none', background: 'transparent', font: 'inherit', cursor: 'pointer' } as const
const keyLink = { ...textButton, color: vars.fg, 'font-weight': 500, 'text-decoration': 'underline', 'text-underline-offset': '3px' } as const
const fold = { ...textButton, color: vars.fgMuted, 'white-space': 'nowrap' } as const
/** The two halves of 「允许这一次 ▾」: one pill, no background of their own. */
const split = { ...action, height: '100%', 'border-radius': 0, background: 'transparent', color: vars.bg } as const
const label = { ...clip, display: 'flex', 'align-items': 'center', gap: '4px', height: `${LABEL}px`, 'font-size': '11px', 'line-height': `${LABEL}px`, 'font-family': vars.fontMono, color: vars.fgMuted } as const
const input = { display: 'block', width: '100%', height: `${INPUT}px`, padding: '6px 10px', 'box-sizing': 'border-box', border: 'none', outline: 'none', 'border-radius': '8px',
  background: tint(4), color: tint(80), font: 'inherit', 'font-size': '12px', 'line-height': '16px' } as const
/** `key-linear`, the same glyph as `KeyRound` in `@gugu/session-ui` (this package cannot import that one). */
const IconKey = () => <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.5">
  <path stroke-linejoin="round" d="M15.68 14.587c3.49 0 6.32-2.818 6.32-6.294S19.17 2 15.68 2S9.363 4.818 9.363 8.293c0 1.61.734 2.781.734 2.781l-7.642 7.61c-.343.342-.823 1.23 0 2.05l.882.878c.343.293 1.205.703 1.91 0l1.03-1.024c1.028 1.024 2.204.439 2.645-.147c.734-1.024-.147-2.049-.147-2.049l.294-.293c1.41 1.406 2.645.586 3.086 0c.735-1.024 0-2.049 0-2.049c-.294-.585-.882-.585-.147-1.317l.882-.878c.705.585 2.155.732 2.792.732Z" />
  <path d="M17.885 8.294a2.2 2.2 0 0 1-2.204 2.195a2.2 2.2 0 0 1-2.204-2.195a2.2 2.2 0 0 1 2.204-2.196a2.2 2.2 0 0 1 2.204 2.196Z" /></g></svg>

const IconEye = (props: { off?: boolean }) => <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
  <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" /><circle cx="12" cy="12" r="3" />{props.off ? <path d="M4 4l16 16" /> : null}</g></svg>
const IconLock = (props: { open?: boolean }) => <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
  <rect x="5" y="10.5" width="14" height="10" rx="2.5" /><path d={props.open ? 'M8.5 10.5V7.5a3.5 3.5 0 0 1 6.8-1.2' : 'M8.5 10.5V7.5a3.5 3.5 0 0 1 7 0v3'} /></g></svg>
const IconClose = () => <svg width="12" height="12" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" /></svg>

/**
 * One input as in Settings → 密码: a hidden value shows on the eye; the lock marks it 保密 (the Agent can only fill it in,
 * never read it) or not. Both appear on hover or focus, inside the input, after the text (no box in a box).
 */
function CardField(props: { value: string; placeholder: string; secret: boolean; lockable: boolean; disabled: boolean; readOnly?: boolean; autocomplete?: string
  label?: string; onInput(value: string): void; onSecret?(secret: boolean): void; onEnter?(): void; onRemove?(): void }) {
  const t = useChatTranslator()
  const [shown, setShown] = createSignal(false)
  const icons = () => (props.secret && !props.readOnly ? 1 : 0) + (props.lockable ? 1 : 0) + (props.onRemove ? 1 : 0)
  return <div class={passwordField} style={{ position: 'relative', flex: '1 1 0', 'min-width': 0, height: `${INPUT}px` }}>
    <input type={props.secret && !shown() ? 'password' : 'text'} autocomplete={props.autocomplete ?? 'off'} spellcheck={false} aria-label={props.label} disabled={props.disabled} readOnly={props.readOnly}
      style={{ ...input, 'padding-right': `${10 + icons() * 24}px` }} class={passwordInput} value={props.value} placeholder={props.placeholder}
      onInput={event => props.onInput(event.currentTarget.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.isComposing) props.onEnter?.() }} />
    <Show when={icons() && !props.disabled}>
      <span class={passwordFieldIcons} style={{ position: 'absolute', right: '2px', top: '2px', display: 'flex' }}>
        <Show when={props.secret && !props.readOnly}>
          <button type="button" class={passwordIconButton} aria-label={shown() ? t('transcript.password.hide') : t('transcript.password.show')} aria-pressed={shown()} onClick={() => setShown(value => !value)}><IconEye off={shown()} /></button>
        </Show>
        <Show when={props.lockable}>
          <button type="button" class={passwordIconButton} aria-label={props.secret ? t('transcript.password.secretOn') : t('transcript.password.secretOff')} aria-pressed={props.secret}
            title={props.secret ? t('transcript.password.secret') : t('transcript.password.notSecret')} onClick={() => { setShown(false); props.onSecret?.(!props.secret) }}><IconLock open={!props.secret} /></button>
        </Show>
        <Show when={props.onRemove}>
          <button type="button" class={passwordIconButton} aria-label={t('transcript.password.removeItem')} onClick={() => props.onRemove?.()}><IconClose /></button>
        </Show>
      </span>
    </Show>
  </div>
}

/** 「+ 添加一项」: one more item of the person's own (a name and a value, 保密 unless unlocked). */
function AddExtra(props: { requestId: string; disabled: boolean }) {
  const t = useChatTranslator()
  const list = () => extrasOf(props.requestId)
  return <button type="button" class={passwordQuietAction} disabled={props.disabled || list().length >= 16}
    style={{ ...quiet, height: `${ADD}px`, padding: '0 6px', 'border-radius': '6px', 'font-weight': 400 }}
    onClick={() => setExtras(props.requestId, [...list(), { id: crypto.randomUUID(), name: '', value: '', secret: true }])}>{t('transcript.password.addItem')}</button>
}

/** The items the person added, a name and a value each; with `add`, 「+ 添加一项」 under them. */
function ExtraRows(props: { requestId: string; disabled: boolean; add?: boolean; onEnter(): void }) {
  const t = useChatTranslator()
  const list = () => extrasOf(props.requestId)
  const change = (id: string, patch: Partial<Extra>) => setExtras(props.requestId, list().map(extra => extra.id === id ? { ...extra, ...patch } : extra))
  return <>
    <For each={list()}>{extra => <div style={{ display: 'flex', gap: '8px', height: `${INPUT}px` }}>
      <input type="text" spellcheck={false} aria-label={t('transcript.password.name')} placeholder={t('transcript.password.name')} disabled={props.disabled} class={passwordInput} style={{ ...input, flex: '0 0 36%', width: '36%' }}
        value={extra.name} onInput={event => change(extra.id, { name: event.currentTarget.value })} />
      <CardField value={extra.value} placeholder={t('transcript.password.value')} label={extra.name || t('transcript.password.value')} secret={extra.secret} lockable disabled={props.disabled} onEnter={props.onEnter}
        onInput={value => change(extra.id, { value })} onSecret={secret => change(extra.id, { secret })}
        onRemove={() => setExtras(props.requestId, list().filter(entry => entry.id !== extra.id))} />
    </div>}</For>
    <Show when={props.add}><div style={{ display: 'flex', 'margin-inline-start': '-6px' }}><AddExtra requestId={props.requestId} disabled={props.disabled} /></div></Show>
  </>
}
/** What 「+ 添加一项」 adds, complete: a name and a value each. Half-filled ones hold the card back. */
const extrasReady = (requestId: string) => extrasOf(requestId).every(extra => !extra.name.trim() && !extra.value || extra.name.trim() && extra.value)
const extrasFilled = (requestId: string) => extrasOf(requestId).filter(extra => extra.name.trim() && extra.value)

/** The card's last line once the person approved: where the fill is, then what 「记住」 did once the login went through. */
function outcomeText(result: string, keep: PasswordFillOutcome['keep'], storing: boolean, t: ChatTranslator): string {
  switch (result) {
    case 'approved': case 'running': return t('transcript.password.filling')
    case 'filled': return t(keep === 'waiting' ? storing ? 'transcript.password.filledKeepAfterSignIn' : 'transcript.password.filledAllowAfterSignIn'
      : keep === 'kept' ? storing ? 'transcript.password.filledKept' : 'transcript.password.filledAllowed'
      : keep === 'dropped' ? storing ? 'transcript.password.filledNotKept' : 'transcript.password.filledNotAllowed' : 'transcript.password.filled')
    case 'saved': return t('transcript.password.saved')
    case 'invalidated': return t('transcript.password.invalidated')
    case 'rejected': return t('transcript.password.rejected')
    case 'expired': return t('transcript.password.expiredAskAgent')
    case 'unavailable': case 'uncertain': return t('transcript.password.fillFailed')
    default: return t('transcript.password.ended')
  }
}

// A run's card is measured by the transcript and rendered with the same fonts and breaks, so its height follows from how
// wide it is drawn and whether the command is shown. One geometry from asking to answered: only the last row changes.
// A command past `CODE_LINES` scrolls in its box.
const CODE_LINE = 18, CODE_LINES = 10, TITLE_LINE = 22, ABOUT_LINE = 20, FACT_LINE = 18, RUN_WIDTH = 600
const BLOCK = 12, BOX = 10, BOX_GAP = 8
const SANS = DEFAULT_CONFIG.fonts.sans.join(', '), MONO = DEFAULT_CONFIG.fonts.mono.join(', ')
const TITLE_FONT = `600 15px ${SANS}`, ABOUT_FONT = `14px ${SANS}`, FACT_FONT = `12px ${SANS}`, CODE_FONT = `12px ${MONO}`
function wrapped(value: string, width: number, font: string) {
  const { softWrapOffsets, visualLineCount } = measureSoftWrap(value, width, font)
  return { value: applySoftWraps(value, softWrapOffsets), lines: visualLineCount }
}
function runLayout(request: PasswordRunShown, width: number, t: ChatTranslator, open: boolean) {
  const inner = width - PAD * 2 - 2
  // 38: the glyph tile and the space after it.
  const title = wrapped(request.name, inner - 38, TITLE_FONT)
  const about = wrapped(request.description, inner, ABOUT_FONT)
  const head = Math.max(28, title.lines * TITLE_LINE)
  let height = 2 + PAD * 2 + head + BLOCK + about.lines * ABOUT_LINE + BLOCK + ABOUT_LINE + GAP + FOOT
  if (!open) return { title, about, head, more: null, height }
  const where = wrapped(t('transcript.password.runCwd', { cwd: request.cwd }), inner - BOX * 2, FACT_FONT)
  // 8: the scrollbar a long command gets, and slack for measured against drawn widths.
  const code = wrapped(request.command, inner - BOX * 2 - 8, CODE_FONT)
  const codeHeight = Math.min(code.lines, CODE_LINES) * CODE_LINE
  const boxHeight = BOX * 2 + (request.secrets.length + where.lines) * FACT_LINE + BOX_GAP + codeHeight
  height += BOX_GAP + boxHeight
  return { title, about, head, more: { where, code, codeHeight, boxHeight }, height }
}

/**
 * password_run: what an Agent wants to run with saved values, allowed or refused here. With `result` (the delivery that
 * ended it, in the transcript) it shows how it ended; without, it follows the request in this computer's vault.
 * `toggle`: the transcript holds whether the command is shown (its row height follows); elsewhere the card does.
 */
export function PasswordRunCard(props: { request: PasswordRunShown & { requestId?: string; deviceId?: string }; result?: PasswordRunResult; toggle?: { id: string; open: boolean } }) {
  const t = useChatTranslator()
  const [shownHere, setShownHere] = createSignal(false)
  const open = () => props.toggle ? props.toggle.open : shownHere()
  // One name per saved entry, however many variables it fills; a link only where there is a vault to open.
  const entries = () => [...new Map(props.request.secrets.map(secret => [secret.credentialId, secret])).values()]
  const openEntry = (credentialId: string) => {
    requestPasswordItem(credentialId)
    window.dispatchEvent(new CustomEvent('__open_settings', { detail: { section: 'passwords' } }))
  }
  let section!: HTMLElement
  const [width, setWidth] = createSignal(RUN_WIDTH)
  const layout = createMemo(() => runLayout(props.request, width(), t, open()))
  const [elsewhere, setElsewhere] = createSignal(false)
  onMount(() => {
    const seen = () => { if (section.offsetWidth) setWidth(section.offsetWidth) }
    seen()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(seen)
    observer.observe(section)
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
      if (ended.decision === 'allowed') return [t('transcript.password.runAllowed'), ended.note].filter(Boolean).join('  ')
      if (ended.decision === 'rejected') return [t('transcript.password.rejected'), ended.note].filter(Boolean).join('  ')
      return t(ended.decision === 'expired' ? 'transcript.password.expired' : 'transcript.password.invalidated')
    }
    if (running()) return t('transcript.password.runAllowed')
    if (elsewhere()) return t('transcript.password.runElsewhere')
    return read() ? t('transcript.password.ended') : ''
  }
  return <section ref={section} data-password-request={props.request.requestId} data-password-run style={{ height: `${layout().height}px`, width: '100%',
    padding: `${PAD}px`, 'box-sizing': 'border-box', border: `1px solid ${tint(10)}`, 'border-radius': '20px', background: vars.bg, overflow: 'hidden',
    display: 'flex', 'flex-direction': 'column', 'font-family': vars.fontSans, color: vars.fg }}>
    <div style={{ display: 'flex', 'align-items': 'center', gap: '10px', height: `${layout().head}px`, 'flex-shrink': 0 }}>
      <span style={{ display: 'flex', 'align-items': 'center', 'justify-content': 'center', width: '28px', height: '28px', 'border-radius': '8px', background: tint(5), color: vars.fgMuted, 'flex-shrink': 0 }}><IconKey /></span>
      <span style={{ font: TITLE_FONT, 'line-height': `${TITLE_LINE}px`, 'white-space': 'pre' }}>{layout().title.value}</span>
    </div>
    <div style={{ 'margin-top': `${BLOCK}px`, height: `${layout().about.lines * ABOUT_LINE}px`, overflow: 'hidden', 'flex-shrink': 0, font: ABOUT_FONT, 'line-height': `${ABOUT_LINE}px`, 'white-space': 'pre' }}>{layout().about.value}</div>
    <div style={{ 'margin-top': `${BLOCK}px`, height: `${ABOUT_LINE}px`, display: 'flex', 'justify-content': 'space-between', gap: '12px', 'flex-shrink': 0, 'font-size': '13px', 'line-height': `${ABOUT_LINE}px`, color: vars.fgMuted }}>
      <span style={{ ...clip }}>{t('transcript.password.runUses')} <For each={entries()}>{(secret, index) => <>
        {index() ? t('transcript.password.listSeparator') : ''}<Show when={ui()} fallback={secret.credential}>
          <button type="button" title={t('transcript.password.runOpenEntry')} style={keyLink} onClick={() => openEntry(secret.credentialId)}>{secret.credential}</button></Show>
      </>}</For></span>
      <button type="button" style={fold} aria-expanded={open()} data-collapse-id={props.toggle?.id} onClick={() => { if (!props.toggle) setShownHere(value => !value) }}>
        {t(open() ? 'transcript.password.runHide' : 'transcript.password.runShow')}</button>
    </div>
    <Show when={layout().more}>{more => <div style={{ 'margin-top': `${BOX_GAP}px`, height: `${more().boxHeight}px`, padding: `${BOX}px`, 'box-sizing': 'border-box', 'border-radius': '10px', background: tint(4), 'flex-shrink': 0, overflow: 'hidden' }}>
      <div style={{ color: tint(60) }}>
        <For each={props.request.secrets}>{secret => <div style={{ ...clip, height: `${FACT_LINE}px`, font: FACT_FONT, 'line-height': `${FACT_LINE}px` }}>
          {t('transcript.password.runSecret', { env: `$${secret.env}`, credential: secret.credential })}</div>}</For>
        <div style={{ height: `${more().where.lines * FACT_LINE}px`, overflow: 'hidden', font: FACT_FONT, 'line-height': `${FACT_LINE}px`, 'white-space': 'pre' }}>{more().where.value}</div>
      </div>
      <pre style={{ margin: `${BOX_GAP}px 0 0`, height: `${more().codeHeight}px`, 'overflow-x': 'hidden', 'overflow-y': 'auto', font: CODE_FONT, 'line-height': `${CODE_LINE}px`, 'white-space': 'pre' }}>{more().code.value}</pre>
    </div>}</Show>
    <div style={{ 'margin-top': `${GAP}px`, height: `${FOOT}px`, display: 'flex', 'align-items': 'center', gap: '8px', 'flex-shrink': 0 }}>
      <Show when={!props.result && waiting()} fallback={<span role="status" title={status()} style={{ ...clip, 'font-size': '13px', 'line-height': '20px', color: vars.fgMuted }}>{status()}</span>}>
        <input type="text" class={passwordInput} style={{ ...input, height: `${FOOT}px`, flex: '1 1 0', 'min-width': 0 }} disabled={busy()} value={note()}
          placeholder={failed() ? t('transcript.password.actionFailed') : t('transcript.password.runNote', { agent: agent() })} aria-label={t('transcript.password.runNote', { agent: agent() })}
          onInput={event => setNote(event.currentTarget.value)} />
        <button type="button" style={quiet} class={passwordQuietAction} disabled={busy()} onClick={() => void decide('reject')}>{t('transcript.password.reject')}</button>
        <button type="button" style={solid} disabled={busy()} onClick={() => void decide('allow_once')}>{t('transcript.password.runAllow')}</button>
      </Show>
    </div>
  </section>
}

/** Metadata is visible on replay; acting requires the same native process's actual pending request. */
export function PasswordRequestCard(props: { request: PasswordRequestView }) {
  // One card per request (every caller keys it): its kind never changes while it is drawn.
  if (props.request.kind === 'run') return <PasswordRunCard request={props.request} />
  return <PasswordCredentialCard request={props.request} />
}
function PasswordCredentialCard(props: { request: Exclude<PasswordRequestView, PasswordRunRequest> }) {
  const save = props.request.kind === 'save'
  const changing = props.request.kind === 'save' && !!props.request.credentialId
  const t = useChatTranslator()
  const [current, setCurrent] = createSignal<PasswordRequestView>()
  const [state, setState] = createSignal(t(save ? 'transcript.password.waitingFill' : 'transcript.password.waitingApproval'))
  const [busy, setBusy] = createSignal(false)
  const [actionError, setActionError] = createSignal('')
  // Once this card settled the request (已允许 / 已拒绝), the refresh its own action triggers must not overwrite that.
  let settled = false
  const scope = window as unknown as { passwordVaultBeta?: PasswordBetaUi; passwordSaveCards?: { forRequest(request: PasswordRequestView): PasswordBetaUi | undefined } }
  const cardUi = scope.passwordSaveCards?.forRequest(props.request) ?? scope.passwordVaultBeta
  const ui = () => cardUi
  const refresh = async () => {
    try {
      const reply = await ui()?.invoke({ type: 'snapshot' })
      const list: PasswordRequestView[] | undefined = reply?.ok ? (save ? reply.snapshot.saves : reply.snapshot.approvals) : undefined
      const pending = list?.find(value => value.requestId === props.request.requestId)
      if (!settled) setCurrent(pending)
      // After 「填入」 the card follows the use itself: what the site did, and whether anything was kept.
      const outcome = reply?.ok ? reply.snapshot.outcomes?.find(value => value.requestId === props.request.requestId) : undefined
      if (outcome) { settled = true; setState(outcomeText(outcome.result, outcome.keep, fills(props.request).some(entry => entry.source !== 'saved'), t)) }
      else if (!pending && !settled) setState(t(Date.now() >= props.request.expiresAt ? 'transcript.password.expired' : 'transcript.password.ended'))
    } catch { if (!settled) { setCurrent(undefined); setState(t(Date.now() >= props.request.expiresAt ? 'transcript.password.expired' : 'transcript.password.unreadable')) } }
  }
  onMount(() => { void refresh(); const close = ui()?.subscribe(() => { void refresh() }); onCleanup(() => close?.()) })
  const act = async (command: PasswordUiCommand, done: string) => {
    if (!current()) return false
    setBusy(true); setActionError('')
    try {
      const result = await ui()?.invoke(command)
      if (result?.ok) { settled = true; setCurrent(undefined); setState(done); return true }
      else setActionError(t(result?.ok === false && result.code === 'SYSTEM_STORAGE_UNAVAILABLE' ? 'transcript.password.storageUnavailable' : 'transcript.password.saveFailed'))
    } catch { setActionError(t('transcript.password.actionFailed')) }
    finally { setBusy(false) }
    return false
  }
  // 「去填写」 opens Settings → 密码 on the same add/edit form; the values never travel through this message.
  const fill = () => {
    requestPasswordFill(props.request.requestId)
    window.dispatchEvent(new CustomEvent('__open_settings', { detail: { section: 'passwords' } }))
  }
  /**
   * The person fills the request right here and saves; values go from these inputs to the vault through the person's
   * own command, as in Settings → 密码. What the Agent proposed (never part of this message) pre-fills the inputs.
   * 「在设置里编辑」 opens the full form for the rest (name, secret marks).
   */
  function saveCard(request: Extract<PasswordRequestView, { kind: 'save' }>) {
    const inputs = request.inputs ?? [{ key: 'account', name: t('transcript.password.account'), secret: false }, { key: 'password', name: t('transcript.password.password'), secret: true }]
    const [values, setValues] = createSignal<Record<string, string>>({})
    const [draftReady, setDraftReady] = createSignal(false)
    let draft: PasswordSaveDraft | undefined, item: PasswordItem | undefined, loaded = false
    const load = async () => {
      if (loaded) return
      loaded = true
      try {
        const reply = await ui()?.invoke({ type: 'save-draft', requestId: request.requestId })
        if (!reply?.ok || !reply.draft) return
        draft = reply.draft
        item = request.credentialId ? reply.snapshot.items.find(entry => entry.reference.id === request.credentialId) : undefined
        setValues(typed => ({ account: draft!.account, password: draft!.password, ...Object.fromEntries(draft!.fields.map(field => [field.id, field.value])), ...typed }))
        setDraftReady(true)
      } catch { loaded = false }
    }
    onMount(() => { void load() })
    onCleanup(() => setValues({}))
    // A value already stored may stay blank (blank keeps it); a new one must be filled.
    const stored = (key: string) => key === 'account' ? !!item?.maskedAccount : key === 'password' ? !!item?.hasPassword : !!item?.fields.some(field => field.id === key)
    // 保密 per input, as the person sets it with the lock (the password always is).
    const [secrets, setSecrets] = createSignal<Record<string, boolean>>({})
    const secretOf = (entry: (typeof inputs)[number]) => entry.key === 'password' || (secrets()[entry.key] ?? entry.secret)
    const ready = () => draftReady() && inputs.every(entry => stored(entry.key) || (values()[entry.key] ?? '').trim()) && extrasReady(request.requestId)
    const submit = () => {
      if (!current() || !ready() || busy()) return
      const typed = values()
      const proposed = draft?.fields ?? []
      const marked = (id: string, fallback: boolean) => secrets()[id] ?? fallback
      const fields = [...(item?.fields ?? []).map(field => ({ id: field.id, name: field.name, value: typed[field.id] ?? '', secret: marked(field.id, field.secret) })),
        ...proposed.filter(field => !item?.fields.some(entry => entry.id === field.id)).map(field => ({ ...field, value: typed[field.id] ?? '', secret: marked(field.id, !!field.secret) })),
        ...extrasFilled(request.requestId).map(extra => ({ id: extra.id, name: extra.name.trim(), value: extra.value, secret: extra.secret }))]
      const account = inputs.find(entry => entry.key === 'account')
      void act({ type: 'save', origin: request.origin, name: draft?.name ?? item?.name ?? '', account: typed.account ?? '',
        accountSecret: account ? secretOf(account) : undefined, password: typed.password ?? '', fields, sites: item?.sites,
        ...(item ? { reference: item.reference } : {}), requestId: request.requestId }, t(changing ? 'transcript.password.changesSaved' : 'transcript.password.saved')).then(saved => { if (saved) { setValues({}); dropCard(request.requestId) } })
    }
    const site = host(request.origin)
    return <section data-password-request={request.requestId} style={{ height: `${passwordCardHeight(request)}px`, width: '100%', 'max-width': '400px',
      padding: `${PAD}px`, 'box-sizing': 'border-box', border: `1px solid ${tint(10)}`, 'border-radius': '20px', background: vars.bg, overflow: 'hidden',
      display: 'flex', 'flex-direction': 'column', gap: `${GAP}px`, 'font-family': vars.fontSans, color: vars.fg }}>
      <div style={{ display: 'flex', 'align-items': 'center', gap: '10px', height: `${HEAD}px`, 'flex-shrink': 0 }}>
        <span style={{ display: 'flex', 'align-items': 'center', 'justify-content': 'center', width: '28px', height: '28px', 'border-radius': '8px', background: tint(5), color: vars.fgMuted, 'flex-shrink': 0 }}><IconKey /></span>
        <div style={{ display: 'flex', 'flex-direction': 'column', 'min-width': 0, flex: '1 1 0' }}>
          <span style={{ ...clip, 'font-size': '13.5px', 'line-height': '20px', 'font-weight': 500 }}>{inputs.some(entry => entry.key === 'password')
            ? t(changing ? 'transcript.password.titleChangePassword' : 'transcript.password.titleSavePassword', { site })
            : t(changing ? 'transcript.password.titleChangeFields' : 'transcript.password.titleSaveFields',
              { site, fields: inputs.map(entry => shownName(entry, t)).join(t('transcript.password.listSeparator')) })}</span>
          <span style={{ ...clip, 'font-size': '12px', 'line-height': '16px', color: vars.fgMuted }}>{requester(request, t)}</span>
        </div>
      </div>
      <p title={request.hint} style={{ margin: 0, height: `${descriptionHeight(request)}px`, 'font-size': '12px', 'line-height': `${request.hint ? HINT_LINE : DESC}px`, color: vars.fgMuted, 'flex-shrink': 0,
        overflow: 'hidden', display: '-webkit-box', '-webkit-box-orient': 'vertical', '-webkit-line-clamp': request.hint ? HINT_LINES : 1, 'overflow-wrap': 'anywhere' }}>
        {request.hint ?? t('transcript.password.saveDescription')}
        <Show when={request.help?.startsWith('https://') ? request.help : undefined}>{help => <> <a href={help()} style={{ color: vars.fg, 'text-decoration': 'underline' }}
          onClick={event => { event.preventDefault(); window.open(help(), '_blank', 'noopener,noreferrer') }}>{t('transcript.password.help')}</a></>}</Show>
      </p>
      <div style={{ display: 'flex', 'flex-direction': 'column', gap: `${INPUT_GAP}px`, 'flex-shrink': 0 }}>
        {inputs.map(entry => <div style={{ display: 'flex', 'flex-direction': 'column', gap: `${LABEL_GAP}px` }}>
          <span style={label}>{shownName(entry, t)}<Show when={secretOf(entry)}><span style={{ opacity: 0.7 }}> {t('transcript.password.secret')}</span></Show></span>
          <CardField value={values()[entry.key] ?? ''} label={shownName(entry, t)} secret={secretOf(entry)} lockable={entry.key !== 'password'} disabled={!current() || busy()}
            autocomplete={entry.key === 'password' ? 'new-password' : 'off'} placeholder={stored(entry.key) ? t('transcript.password.storedKeep') : entry.key === 'account' ? t('transcript.password.accountPlaceholder') : ''}
            onInput={value => setValues(list => ({ ...list, [entry.key]: value }))} onSecret={secret => setSecrets(list => ({ ...list, [entry.key]: secret }))} onEnter={submit} />
        </div>)}
        <ExtraRows requestId={request.requestId} disabled={!current() || busy()} add onEnter={submit} />
      </div>
      <div style={{ height: `${FOOT}px`, display: 'flex', 'align-items': 'center', gap: '8px', 'flex-shrink': 0 }}>
        <Show when={current()} fallback={<span role="status" style={{ ...clip, 'font-size': '12px', 'line-height': '16px', color: vars.fgMuted }}>{state()}</span>}>
          <Show when={actionError()}><span role="alert" style={{ ...clip, 'font-size': '11px', color: vars.fgMuted }}>{actionError()}</span></Show>
          <Show when={scope.passwordVaultBeta && !actionError()}><button type="button" style={{ ...quiet, 'padding-inline-start': 0 }} class={passwordQuietAction} disabled={busy()} onClick={fill}>{t('transcript.password.editInSettings')}</button></Show>
          <span style={{ flex: '1 1 0' }} />
          <button type="button" style={quiet} class={passwordQuietAction} disabled={busy()} onClick={() => { void act({ type: 'reject-save', requestId: request.requestId }, t('transcript.password.rejected')).then(() => dropCard(request.requestId)) }}>{t('transcript.password.reject')}</button>
          <button type="button" style={{ ...solid, opacity: ready() ? 1 : 0.4, cursor: ready() ? 'pointer' : 'default' }} disabled={busy() || !ready()} onClick={submit}>{t('transcript.password.save')}</button>
        </Show>
      </div>
    </section>
  }
  const view = () => current() ?? props.request
  const use = props.request.kind === 'save' ? undefined : props.request
  const site = host(props.request.origin)
  const fillName = (entry: Fill) => shownName({ key: entry.key, name: entry.value }, t)
  // The ask in the person's words: a password among the values is a login; anything else is filling in.
  const title = save ? t(changing ? 'transcript.password.titleChangePassword' : 'transcript.password.titleSavePassword', { site })
    : t(!use?.fills?.length || use.fills.some(fill => vaultKey({ key: fill.key, name: fill.value }) === 'password') ? 'transcript.password.titleSignIn' : 'transcript.password.titleFill', { site })
  /**
   * Keeping and using are two steps. A value not in the vault yet: the person types it, 「填入」 fills the page, and
   * 「存到咕咕」 keeps it (allowing nobody). A saved value: the person allows this use, once or always (this Agent, on
   * this website, without asking again); a secret going into an ordinary input is allowed once at a time.
   */
  const [typed, setTyped] = createSignal<Record<number, string>>({})
  const storing = storingOf(props.request)
  const agent = () => view().agentName || t('transcript.password.thisAgent')
  /** Already in the vault: the same row, ticked and fixed, saying where it is. */
  const stored = () => item()?.name || (use?.credential) || site
  const tip = () => storing ? t('transcript.password.tipStoring', { agent: agent() }) : t('transcript.password.tipStored', { name: stored() })
  /** The row can be changed only for values not saved yet, and only where keeping them is offered. */
  const choosable = () => storing && !!use?.remember && !!current() && !busy()
  /** 「始终允许」 is offered where a standing allowance may be given (not into an input that shows the secret). */
  const always = !storing && use?.remember === 'auto'
  const [menu, setMenu] = createSignal(false)
  const closeMenu = (event: Event) => { if (!(event.target as Element | null)?.closest?.('[data-password-menu]')) setMenu(false) }
  onMount(() => { document.addEventListener('pointerdown', closeMenu, true); onCleanup(() => document.removeEventListener('pointerdown', closeMenu, true)) })
  /** 「存到咕咕」 is on unless the person unticked it (kept outside the card: the card's height follows it). */
  const remember = () => !keepOffStore()[props.request.requestId]
  const setRemember = (on: boolean) => setKeepOffStore(all => ({ ...all, [props.request.requestId]: !on }))
  /** 保密 per typed value, as the person sets it with the lock (the password always is). */
  const [secretAt, setSecretAt] = createSignal<Record<number, boolean>>({})
  const secretOf = (entry: Fill, index: number) => entry.key === 'password' || (secretAt()[index] ?? !!entry.secret)
  const [item, setItem] = createSignal<PasswordItem>()
  onMount(() => {
    const credentialId = props.request.kind === 'save' ? undefined : props.request.credentialId
    if (credentialId) void ui()?.invoke({ type: 'snapshot' }).then(reply => { if (reply?.ok) setItem(reply.snapshot.items.find(entry => entry.reference.id === credentialId)) })
  })
  onCleanup(() => setTyped({}))
  /** What an input starts with: a value the Agent gave, or a saved one that is not secret (from the person's own snapshot). */
  const preset = (entry: Fill) => {
    if (entry.source === 'given') return entry.given ?? ''
    if (entry.secret || entry.source === 'missing') return ''
    const value = item()
    return (entry.key === 'account' ? value?.account : value?.fields.find(field => field.id === entry.key)?.value) ?? ''
  }
  const text = (entry: Fill, index: number) => typed()[index] ?? preset(entry)
  const ready = () => fills(props.request).every((entry, index) => entry.source !== 'missing' || text(entry, index).trim()) && (!addingOf(props.request) || extrasReady(props.request.requestId))
  const decide = (decision: 'allow_once' | 'reject', done: string, allowAlways = false) => {
    if (decision !== 'reject' && !ready()) return
    setMenu(false)
    const list = fills(props.request).map((entry, index) => { const value = typed()[index]; return value !== undefined && value !== preset(entry) ? value : '' })
    // `remember`: on a card to fill in, keep what was typed; on a card to allow, allow always.
    const keep = decision !== 'reject' && !!use?.remember && (storing ? remember() : allowAlways)
    // With 「存到咕咕」: how each value is to be kept (保密 or not), and the items the person added.
    const keeping = keep && storing
    const extra = keeping ? extrasFilled(props.request.requestId).map(entry => ({ name: entry.name.trim(), value: entry.value, secret: entry.secret })) : []
    void act({ type: 'decide', requestId: props.request.requestId, decision, ...(decision !== 'reject' && list.some(Boolean) ? { typed: list } : {}), ...(keep ? { remember: true } : {}),
      ...(keeping ? { secret: fills(props.request).map(secretOf) } : {}), ...(extra.length ? { extra } : {}) }, done).then(() => { setTyped({}); dropCard(props.request.requestId) })
  }
  if (props.request.kind === 'save') return saveCard(props.request)
  return <section data-password-request={props.request.requestId} style={{ height: `${passwordCardHeight(props.request)}px`, width: '100%', 'max-width': '400px',
    padding: `${PAD}px`, 'box-sizing': 'border-box', border: `1px solid ${tint(10)}`, 'border-radius': '20px', background: vars.bg, overflow: 'hidden',
    display: 'flex', 'flex-direction': 'column', gap: `${GAP}px`, 'font-family': vars.fontSans, color: vars.fg }}>
    <div style={{ display: 'flex', 'align-items': 'center', gap: '10px', height: `${HEAD}px`, 'flex-shrink': 0 }}>
      <span style={{ display: 'flex', 'align-items': 'center', 'justify-content': 'center', width: '28px', height: '28px', 'border-radius': '8px', background: tint(5), color: vars.fgMuted, 'flex-shrink': 0 }}><IconKey /></span>
      <div style={{ display: 'flex', 'flex-direction': 'column', 'min-width': 0 }}>
        <span style={{ ...clip, 'font-size': '13.5px', 'line-height': '20px', 'font-weight': 500 }}>{title}</span>
        <span style={{ ...clip, 'font-size': '12px', 'line-height': '16px', color: vars.fgMuted }}>{requester(view(), t)}</span>
      </div>
    </div>
    <Show when={fills(props.request).length}>
      <div style={{ display: 'flex', 'flex-direction': 'column', gap: `${INPUT_GAP}px`, 'flex-shrink': 0 }}>
        {/* The page's own form, input by input: its name for the input over an input holding what goes in. A non-secret
            value shows as it is; a secret one stays hidden and is the stored one unless the person types another here,
            which replaces it for this use only. */}
        {fills(props.request).map((entry, index) => <div style={{ display: 'flex', 'flex-direction': 'column', gap: `${LABEL_GAP}px` }}>
          <span style={label}><span style={clip}>{entry.input || fillName(entry)}</span>
            <Show when={entry.input && entry.input !== entry.value}><span style={{ 'flex-shrink': 0, opacity: 0.7 }}> {fillName(entry)}</span></Show>
            <Show when={entry.plain}><span style={{ 'flex-shrink': 0, color: vars.fgPermission }}> {t('transcript.password.plain')}</span></Show>
            <Show when={entry.source !== 'saved' && storing && remember() && secretOf(entry, index)}><span style={{ 'flex-shrink': 0, opacity: 0.7 }}> {t('transcript.password.secret')}</span></Show></span>
          {/* A value to keep can be looked at and marked 保密 or not, as in Settings; a saved one is only shown. */}
          <CardField value={text(entry, index)} label={entry.input || fillName(entry)} secret={entry.source === 'saved' ? !!entry.secret : secretOf(entry, index)}
            lockable={entry.source !== 'saved' && storing && !!use?.remember && remember() && entry.key !== 'password'} readOnly={!storing} disabled={!current() || busy()}
            placeholder={entry.source === 'missing' ? t(/^[\x21-\x7e]/.test(fillName(entry)) ? 'transcript.password.fillPlaceholderLatin' : 'transcript.password.fillPlaceholder', { name: fillName(entry) }) : entry.secret ? t('transcript.password.saved') : ''}
            onInput={value => setTyped(list => ({ ...list, [index]: value }))} onSecret={secret => setSecretAt(list => ({ ...list, [index]: secret }))}
            onEnter={() => decide('allow_once', t('transcript.password.filling'))} />
        </div>)}
        <Show when={addingOf(props.request)}><ExtraRows requestId={props.request.requestId} disabled={!current() || busy()} onEnter={() => decide('allow_once', t('transcript.password.filling'))} /></Show>
      </div>
    </Show>
    <Show when={notes(props.request, t).length}>
      <div style={{ display: 'flex', 'flex-direction': 'column', gap: `${NOTE_GAP}px`, 'flex-shrink': 0 }}>
        {notes(props.request, t).map(([note, caution]) => <span title={note} style={{ display: 'flex', 'align-items': 'center', gap: '8px', height: `${NOTE}px`, 'font-size': '12px', 'line-height': '16px', color: caution ? vars.fg : tint(60) }}>
          <span aria-hidden="true" style={{ width: '4px', height: '4px', 'border-radius': '50%', background: caution ? vars.fgPermission : tint(20), 'flex-shrink': 0 }} /><span style={clip}>{note}</span></span>)}
      </div>
    </Show>
    {/* Every card has this row: a value not saved yet may be kept or not; a saved one shows it is kept. Keeping, the
        person may add items of their own, on the right. */}
    <div style={{ display: 'flex', 'align-items': 'center', height: `${CHECK}px`, 'flex-shrink': 0 }}>
    <label style={{ position: 'relative', display: 'flex', 'align-items': 'center', gap: '8px', height: `${CHECK}px`, 'font-size': '12px', 'line-height': '16px', color: choosable() ? vars.fg : vars.fgMuted, cursor: choosable() ? 'pointer' : 'default', 'flex-shrink': 0 }}>
      <input type="checkbox" checked={storing ? !!use?.remember && remember() : true} disabled={!choosable()} onChange={event => setRemember(event.currentTarget.checked)} />
      {t('transcript.password.keepInGugu')}
      <span role="img" tabindex="0" aria-label={tip()} data-tip={tip()} class={passwordTip}>i</span>
    </label>
    <Show when={addingOf(props.request) && current()}><span style={{ display: 'flex', 'margin-inline-start': 'auto', 'margin-inline-end': '-6px' }}><AddExtra requestId={props.request.requestId} disabled={!current() || busy()} /></span></Show>
    </div>
    <div style={{ position: 'relative', height: `${FOOT}px`, display: 'flex', 'align-items': 'center', 'justify-content': 'flex-end', gap: '8px', 'flex-shrink': 0 }}>
      <Show when={current()} fallback={<span role="status" style={{ ...clip, 'font-size': '12px', 'line-height': '16px', color: vars.fgMuted, 'margin-inline-end': 'auto' }}>{state()}</span>}>
        <button type="button" style={quiet} class={passwordQuietAction} disabled={busy()} onClick={() => decide('reject', t('transcript.password.rejected'))}>{t('transcript.password.reject')}</button>
        <Show when={menu()}>
          <div role="menu" data-password-menu style={{ position: 'absolute', right: 0, bottom: `calc(100% + 6px)`, padding: '4px', 'border-radius': '12px', background: vars.bg,
            border: `1px solid ${tint(10)}`, 'box-shadow': `0 6px 24px ${tint(12)}`, 'z-index': 1 }}>
            <button type="button" role="menuitem" class={passwordQuietAction} onClick={() => decide('allow_once', t('transcript.password.filling'), true)}
              style={{ ...quiet, color: vars.fg, height: '32px', 'border-radius': '8px', padding: '0 10px' }}>{t('transcript.password.allowAlways')}</button>
          </div>
        </Show>
        <Show when={storing} fallback={
          // 「允许这一次」 with 「始终允许」 folded under its arrow.
          <div data-password-menu style={{ display: 'flex', 'align-items': 'stretch', height: `${FOOT}px`, 'border-radius': '999px', background: vars.fg, overflow: 'hidden' }}>
            <button type="button" class={passwordSplitPart} style={{ ...split, 'padding-inline': always ? '12px 10px' : '12px' }} disabled={busy()}
              onClick={() => decide('allow_once', t('transcript.password.filling'))}>{t('transcript.password.allowOnce')}</button>
            <Show when={always}>
              <span aria-hidden="true" style={{ width: '1px', margin: '8px 0', background: `color-mix(in srgb, ${vars.bg} 28%, transparent)` }} />
              <button type="button" aria-label={t('transcript.password.more')} aria-haspopup="menu" aria-expanded={menu()} class={passwordSplitPart} style={{ ...split, padding: '0 10px 0 8px' }}
                disabled={busy()} onClick={() => setMenu(value => !value)}>
                <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" /></svg>
              </button>
            </Show>
          </div>}>
          <button type="button" style={{ ...solid, opacity: ready() ? 1 : 0.4, cursor: ready() ? 'pointer' : 'default' }} disabled={busy() || !ready()}
            onClick={() => decide('allow_once', t('transcript.password.filling'))}>{t('transcript.password.fill')}</button>
        </Show>
      </Show>
    </div>
  </section>
}
