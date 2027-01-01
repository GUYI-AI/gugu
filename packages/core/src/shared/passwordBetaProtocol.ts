/** Trusted desktop UI protocol. Never register these methods as Agent tools. */
interface PasswordReference { id: string; version: number; epoch: string }
export interface PasswordGrant { subject: string; level: 'read' | 'write' }
/** One credential: a website and named values. Values marked non-secret are included (`account`, a field's `value`);
 * secret ones never are. `sites`: other websites it may be filled into, besides its own. */
export interface PasswordItem { reference: PasswordReference; name: string; origin: string; account?: string; maskedAccount: string; accountSecret: boolean
  hasPassword: boolean; fields: { id: string; name: string; secret: boolean; value?: string }[]; grants: PasswordGrant[]; sites: string[] }
/** `secret` defaults to true. Only the person turns a secret value non-secret. */
export interface PasswordField { id: string; name: string; value: string; secret?: boolean }
/** Plaintext for the person only, after local verification; never part of a snapshot. */
export interface PasswordSecrets { account: string; password: string; fields: PasswordField[] }
/**
 * An Agent asking to fill a saved credential's values into a website. `origin`: where they go. `fields`: which values.
 * `credential`: its name when it is not that website's own. `elsewhere`: the website is neither the credential's own nor
 * one of its sites (the person may remember it). `exposed`: secret values going into ordinary inputs, which a page can
 * show again. Metadata only.
 */
export interface PasswordApproval { kind?: 'login'; requestId: string; origin: string; agent: string; agentName: string; sessionTitle: string; sessionId: string; deviceId: string; maskedAccount: string; expiresAt: number
  fields?: string[]; credential?: string; elsewhere?: boolean; exposed?: string[]
  /** Value by value: which one goes into which input of the page (the page's own name for it; `plain`: a secret into an
   * ordinary input). `submit`: the button clicked afterwards, empty when the form is submitted. `always`: 「始终允许」 can be given. */
  fills?: { value: string; key?: string; input: string; secret?: boolean; plain?: boolean
    /** saved: in the vault · given: the Agent already knew it (`given`, never a secret) · missing: the person types it. */
    source?: 'saved' | 'given' | 'missing'; given?: string }[]; submit?: string
  /** The card's 「记住」: `auto` keeps what was typed and lets this Agent fill it next time without asking; `keep` only keeps it. */
  remember?: 'auto' | 'keep'
  /** The credential, so the person's own card can show its non-secret values from the snapshot. */
  credentialId?: string }
/** An Agent asking the person to save a new credential, or to change one it may not write. Metadata only. */
export interface PasswordSaveRequest { kind: 'save'; requestId: string; origin: string; credentialId?: string; agent: string; agentName: string; sessionTitle: string; sessionId: string; deviceId: string; maskedAccount?: string; expiresAt: number
  /** What the card asks the person to fill, in order (names only): `account` / `password`, or a field's id. */
  inputs?: PasswordSaveInput[]; saveKey?: string
  /** What the Agent says to enter and where to get it ("A GitHub fine-grained token: Pull requests read/write"), and an
   * https page that makes one. Shown on the card; never a value. */
  hint?: string; help?: string }
interface PasswordSaveInput { key: string; name: string; secret: boolean }
/** An Agent asking to run one command with saved values in its environment (password_run). Metadata only: the values go
 * into that process and nowhere else. `secrets`: which credential (its name) each variable comes from, and which of its
 * values (`field`: `password`, `account` or the field's name; absent in requests from before it was shown). */
export interface PasswordRunRequest { kind: 'run'; requestId: string; origin: string; agent: string; agentName: string; sessionTitle: string; sessionId: string; deviceId: string; expiresAt: number
  /** The Agent's plain words for the person: what this run is for, and what it does. */
  name: string; description: string
  command: string; cwd: string; secrets: { env: string; credential: string; credentialId: string; field?: string }[]
  /** Allowed, and its command is being run: the request's Ask says so to a surface without the vault. */
  running?: true }
export type PasswordRunDecision = 'allowed' | 'rejected' | 'expired' | 'invalidated'
/** How a run request ended: the first line after the prefix in the delivery the Agent reads, drawn there as the card. */
export interface PasswordRunResult { request: PasswordRunShown; decision: PasswordRunDecision; note?: string
  /** Allowed, but the command never started (a check at that moment refused it, or it could not start). */
  notRun?: true
  /** How the command that started ended: `failed` also for a signal or a time limit. Absent when its result was lost. */
  ran?: 'completed' | 'failed' }
/** What the card draws of a run request. The Agent reads it too, so no request, session or device id is in it. */
export type PasswordRunShown = Pick<PasswordRunRequest, 'kind' | 'agentName' | 'name' | 'description' | 'command' | 'cwd' | 'secrets'>
export const PASSWORD_RUN_RESULT_PREFIX = 'gugu-password-run-v1\n'
/** What a run card draws as it is. In a command or folder (`codeShown`): printable ASCII and the full-width Chinese,
 * Japanese and Korean characters that are each a glyph of their own; nothing that combines with or lays over its
 * neighbours, so nothing there can paint over another line. In words (the Agent's, an entry's name): any letter with its
 * marks, digit, punctuation or symbol, on one line. Never a code point a font may draw as nothing (blank braille, the
 * object replacement character, fillers), nor marks stacked past three on one character. */
function codeShown(char: string): boolean {
  const point = char.codePointAt(0)!
  if (point === 0x0a || point >= 0x20 && point <= 0x7e) return true
  if (/^\p{M}$/u.test(char)) return false
  // Letters: ideographs, hiragana, full-width katakana (not the half-width forms, U+FF66 to U+FF9D) and Hangul syllables
  // (each one glyph, not the conjoining letters they are built from).
  return CODE_MARKS.includes(char) || point >= 0xac00 && point <= 0xd7a3
    || /^(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])\p{Lo}$/u.test(char) && (point < 0xff66 || point > 0xff9d)
}
/** The marks and punctuation drawn as they are in a command: the ones CJK text is written with every day. Not the others,
 * which pass for what a shell reads (＂ ＇ ＃ ＼ ｀ 〝 〟 ヽ 〡) and are none of it. */
const CODE_MARKS = '々〇ー・！（），：；？、。《》「」『』【】'
const WORDS_SHOWN = /^[\p{L}\p{M}\p{N}\p{P}\p{S} \u3000]$/u
const NEVER_SHOWN = /^[\p{Default_Ignorable_Code_Point}\u2800\ufffc]$/u
/** Combining marks drawn on one character, at most: more stack up or down over the rest of the card. */
const MARKS_SHOWN = 3
/** Spaces drawn in a row, at most: a longer run would leave what follows it far off, where it is easy to miss. */
const SPACES_SHOWN = 15
/** A space in a folder that could pass unseen: anywhere but one alone between two characters of a name. */
const folderSpace = (before = '/', after = '/') => /[ /]/.test(before) || /[ /]/.test(after)
/** `text` as the card shows it: every other character as a visible ‹U+XXXX›, so what is drawn is what runs, whatever
 * new invisible character appears. `codes`: each code it holds, once, in order; the card names them. */
export function passwordRunVisible(text: string, kind: 'code' | 'folder' | 'words'): { text: string; codes: string[] } {
  const codes = new Set<string>()
  let marks = 0, spaces = 0
  const shown = [...text].map((char, at, all) => {
    marks = /^\p{M}$/u.test(char) ? marks + 1 : 0
    spaces = char === ' ' ? spaces + 1 : 0
    const plain = kind === 'words' ? WORDS_SHOWN.test(char) : codeShown(char) && !(kind === 'folder' && (char === '\n' || char === ' ' && folderSpace(all[at - 1], all[at + 1])))
    if (plain && !NEVER_SHOWN.test(char) && marks <= MARKS_SHOWN && spaces <= SPACES_SHOWN) return char
    const code = `‹U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}›`
    codes.add(code)
    return code
  }).join('')
  return { text: shown, codes: [...codes] }
}
/** A code as `passwordRunVisible` writes it, also when a line break was put inside it. Splits a text into what is
 * between codes (even places) and the codes (odd places). */
export const PASSWORD_RUN_CODE = /(‹\n?U\n?\+[0-9A-F\n]+›)/
/** The notice naming the codes a card shows: the first three, and how many more. */
export function passwordRunCodesNotice(codes: readonly string[], translate: (key: 'transcript.password.runEscaped' | 'transcript.password.runEscapedMore', values: Record<string, string | number>) => string): string | null {
  if (!codes.length) return null
  const first = codes.slice(0, 3).join(' ')
  return codes.length > 3 ? translate('transcript.password.runEscapedMore', { codes: first, more: codes.length - 3 })
    : translate('transcript.password.runEscaped', { codes: first })
}
export function passwordRunResultOf(body: string): PasswordRunResult | null {
  if (!body.startsWith(PASSWORD_RUN_RESULT_PREFIX)) return null
  try {
    const value = JSON.parse(body.slice(PASSWORD_RUN_RESULT_PREFIX.length).split('\n', 1)[0]!) as PasswordRunResult
    const shown = value.request
    return shown?.kind === 'run' && [shown.name, shown.description, shown.command, shown.cwd].every(text => typeof text === 'string') && Array.isArray(shown.secrets) ? value : null
  } catch { return null }
}
export type PasswordRequestView = PasswordApproval | PasswordSaveRequest | PasswordRunRequest
/** What the Agent proposed. Shown only in the person's own add/edit form, never in a message. */
export interface PasswordSaveDraft { origin: string; name?: string; account: string; accountSecret?: boolean; password: string; fields: PasswordField[]; credentialId?: string; agentName: string }
/** Cards posted as owner notifications before requests became Asks: still drawn where they are in older sessions. */
export const PASSWORD_REQUEST_PREFIX = 'gugu-password-request-v1\n'
/** A pending request is an Ask of its Agent's session with this source; its payload is the `PasswordRequestView`. */
export const PASSWORD_ASK_SOURCE = 'password'
/** The Ask's one option, for surfaces that do not draw the card: turns down this request only. */
export const PASSWORD_ASK_REJECT = 'reject'
/** The request a session's `password` Ask carries, when it is one. */
export function passwordAskOf(origin: { source: string; payload?: unknown } | undefined): PasswordRequestView | null {
  if (origin?.source !== PASSWORD_ASK_SOURCE) return null
  const view = origin.payload as Partial<PasswordRequestView> | null
  return view && typeof view.requestId === 'string' && typeof view.origin === 'string' && typeof view.sessionId === 'string' && typeof view.agent === 'string'
    ? view as PasswordRequestView : null
}
/** Cross-device sync (#2481). joining: this device waits for approval on another device, `code` once both sides are
 * ready · blocked: this device joined before with a key it no longer has · ready: the account's devices and requests.
 * way, while it waits: no computer is there that could let it in; the code is left, or nobody (`retry`: and the passwords
 * here do not open for now, so nothing can be given up yet). */
interface PasswordSyncDevice { deviceId: string; label: string; platform: string; current: boolean }
export interface PasswordSyncRequest extends PasswordSyncDevice { stage: 'new' | 'elsewhere' | 'waiting' | 'compare' | 'mismatch'; code?: string }
interface PasswordSyncWaiting { recovery?: boolean; way?: 'recover' | 'reset' | 'retry'; kept?: boolean }
/** What a computer can still do whose key of the passwords does not open (any more). join: ask to be let in again · recover:
 * type the recovery code · restore: get them from the cloud · reset: delete them there and begin anew · empty: the cloud has
 * none. With passwords here that open (`kept`), these stay whatever is chosen. */
export type PasswordWayOut = 'join' | 'recover' | 'restore' | 'reset' | 'empty'
export type PasswordSyncView = { state: 'off' } | { state: 'joining'; code?: string } & PasswordSyncWaiting | { state: 'blocked' } & PasswordSyncWaiting
  | { state: 'refused' } & PasswordSyncWaiting
  /** Its key failed for long enough. Where the list cannot be shown either, the reply is the code `LOST` with this way. */
  | { state: 'lost'; way: PasswordWayOut; kept: boolean }
  | { state: 'ready'; devices: PasswordSyncDevice[]; requests: PasswordSyncRequest[]; recovery: 'set' | 'unset' | 'ask' }
/**
 * Where an approved card's use is: `running`, then `filled` (the values are in the page) or why not. `keep`: what 「记住」
 * did: `waiting` for the login to go through, `kept` in the vault, or `dropped` (it did not go through).
 */
export interface PasswordFillOutcome { requestId: string; result: string; keep?: 'waiting' | 'kept' | 'dropped' }
export interface PasswordSnapshot { items: PasswordItem[]; approvals: PasswordApproval[]; saves: PasswordSaveRequest[]; sync?: PasswordSyncView
  outcomes?: PasswordFillOutcome[]; runs?: PasswordRunRequest[]; /** The computer this vault is on. */ deviceId?: string; /** It can check who is at it, and so show a kept value (`reveal`). */ canReveal?: boolean }
/** A value the person added on a card under a name of theirs, to keep with the credential. */
export interface PasswordExtraValue { name: string; value: string; secret: boolean }
export type PasswordUiCommand =
  | { type: 'snapshot' }
  /** Without reference: add. With reference: edit, where blank account/password/field values keep the stored value.
   * With requestId: the person completes that Agent's save request. */
  | { type: 'save'; origin: string; name?: string; account: string; accountSecret?: boolean; password: string; fields: PasswordField[]; sites?: string[]; reference?: PasswordReference; requestId?: string }
  | { type: 'delete'; reference: PasswordReference }
  /** The password files are gone from this computer (`DATA_MISSING`). `retry` looks for them again, here and in the cloud.
   * `start-empty` goes on without them, only where the cloud has none for it: with `DATA_MISSING_SYNCED` it brings them back
   * once it can be reached, with `DATA_MISSING_UNOPENED` it has them and they cannot be opened yet. */
  | { type: 'retry' }
  | { type: 'start-empty' }
  /** The person takes the way out that the last snapshot said. Refused where another one is left by now, or the cloud says nothing.
   * `recover` is taken with the code itself (`sync-recover`). */
  | { type: 'way-out'; way: Exclude<PasswordWayOut, 'recover'> }
  | { type: 'reveal'; reference: PasswordReference }
  | { type: 'grants'; reference: PasswordReference; grants: PasswordGrant[] }
  /** allow_always: allow, and from now on this Agent uses this credential on this website without asking. */
  /** typed: what the person typed on the card, by position (blank: the saved or given value). remember: the card's 「记住」. */
  /** `secret`: per value, 保密 or not, as the person marked it for 「存到咕咕」; `extra`: items the person added to keep with them. */
  | { type: 'decide'; requestId: string; decision: 'allow_once' | 'reject'; typed?: string[]; remember?: boolean; secret?: boolean[]; extra?: PasswordExtraValue[]; /** With either answer to a run: what the person wrote for the Agent. */ note?: string }
  | { type: 'save-draft'; requestId: string }
  | { type: 'reject-save'; requestId: string }
  /** Another device asks to join (the app opens it on the machine the person is at): allow after comparing the
   * digits, or refuse. Removing a device is Settings → 设备, which re-keys. */
  | { type: 'sync-approve'; deviceId: string }
  | { type: 'sync-reject'; deviceId: string }
  /** This device was refused, and the person asks again (with a new device key). */
  | { type: 'sync-ask-again' }
  /** Recovery code (a device on paper): generate or replace it, drop it, decline the offer, or join with it. Generating
   * and recovering answer with `recoveryCode`, shown once. */
  | { type: 'sync-recovery-create' }
  | { type: 'sync-recovery-remove' }
  | { type: 'sync-recovery-skip' }
  | { type: 'sync-recover'; code: string }
export type PasswordUiReply = { ok: true; snapshot: PasswordSnapshot; secrets?: PasswordSecrets; draft?: PasswordSaveDraft; recoveryCode?: string }
  | { ok: false; code: string; /** With the code `LOST`. */ way?: PasswordWayOut }
export interface PasswordBetaUi { invoke(command: PasswordUiCommand): Promise<PasswordUiReply>; subscribe(listener: () => void): () => void }
/** The preload's vault channel: every command names the account the page shows (`owner`). */
export interface PasswordVaultHost { invoke(owner: string | null, command: PasswordUiCommand): Promise<PasswordUiReply>; subscribe(listener: () => void): () => void }

/** 「去填写」 in a chat card hands one save request to Settings → 密码, which may not be mounted yet. */
export const PASSWORD_FILL_EVENT = 'gugu:password-fill'
const FILL_KEY = '__guguPasswordFill'
export function requestPasswordFill(requestId: string): void {
  (globalThis as Record<string, unknown>)[FILL_KEY] = requestId
  globalThis.dispatchEvent?.(new Event(PASSWORD_FILL_EVENT))
}
export function takePasswordFill(): string | undefined {
  return takeHanded(FILL_KEY)
}
const ITEM_KEY = '__guguPasswordItem'
/** A card's link to one saved entry: Settings → 密码 opens at it. */
export function requestPasswordItem(credentialId: string): void {
  (globalThis as Record<string, unknown>)[ITEM_KEY] = credentialId
  globalThis.dispatchEvent?.(new Event(PASSWORD_FILL_EVENT))
}
export function takePasswordItem(): string | undefined {
  return takeHanded(ITEM_KEY)
}
function takeHanded(key: string): string | undefined {
  const scope = globalThis as Record<string, unknown>, value = scope[key]
  delete scope[key]
  return typeof value === 'string' ? value : undefined
}
/** The strongest level any of the caller's subjects (its Agent) holds on a credential. */
export function passwordGrantLevel(grants: readonly PasswordGrant[], subjects: readonly string[]): 'read' | 'write' | undefined {
  let level: 'read' | 'write' | undefined
  for (const grant of grants) if (subjects.includes(grant.subject)) level = level === 'write' ? 'write' : grant.level
  return level
}
