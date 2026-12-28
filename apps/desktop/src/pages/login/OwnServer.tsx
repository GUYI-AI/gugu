// @@@own-server - connecting to a self-hosted installation from the sign-in screen, and the mark that stays on every
// screen while the app runs against one.
import { ownServer } from '@gugu/core/cloud/ownServer'
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { Collapse } from '@/components/ui/Collapse'
import { Button } from '@/components/ui/Button'
import { EdgeTrace } from '@/components/ui/EdgeTrace'
import { IconButton } from '@/components/ui/IconButton'
import { Popover, PopoverContent } from '@/components/ui/Popover'
import { Sheet } from '@/components/ui/Sheet'
import { PhoneBottomSheetHeader } from '@/mobile/PhoneBottomSheetHeader'
import { Hint } from '@/components/ui/Tooltip'
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator'
import { Server } from '@/lib/icons'
import { logout } from '@/lib/authLogout'
import {
  editAddress, leaveAddress, openAddress, ownServerHost, submitAddress, switchToHttp, typeAddress, useOwnServerForm, useOwnServerState, type OwnServerState,
} from './ownServerStore'
import './ownServer.css'

/** Opens and closes in place; closed content takes no room and cannot be focused. */
export function Fold({ open, children, className = '' }: { open: boolean; children: ReactNode; className?: string }) {
  const [still, setStill] = useState(true)
  const first = useRef(true)
  useLayoutEffect(() => {
    if (first.current) { first.current = false; return }
    setStill(false)
    const timer = setTimeout(() => setStill(true), 320)
    return () => clearTimeout(timer)
  }, [open])
  if (!ownServerHost()) return <>{children}</>
  return <Collapse open={open} className={`gg-own-fold ${still && open ? '[&>div]:overflow-visible' : ''} ${className}`}><div className="gg-own-fold-body">{children}</div></Collapse>
}

/** The line under the title says which of the two sign-ins this is. */
export function OwnServerLine({ text }: { text: string }) {
  const { t } = useTranslation('main')
  const { addressing } = useOwnServerForm()
  if (!ownServerHost()) return <p>{text}</p>
  return <p className="gg-own-line">
    <span data-on={!addressing || undefined} aria-hidden={addressing}>{text}</span>
    <span data-on={addressing || undefined} aria-hidden={!addressing}>{t('ownServer.connectYours')}</span>
  </p>
}

export function OwnServerEntry({ disabled }: { disabled: boolean }) {
  const { t } = useTranslation('main')
  const { open, server } = useOwnServerState()
  if (!ownServerHost()) return null
  const away = open || !!server
  // The box must take the caret inside this click, so the phone keyboard comes up with it.
  return <div className="gg-own-entry">
    <Button type="button" variant="ghost" size="sm" disabled={disabled} data-testid={away ? 'own-server-back' : 'own-server-open'}
      onClick={away ? leaveAddress : () => flushSync(openAddress)}>
      {t(away ? 'ownServer.backToOfficial' : 'ownServer.connectYours')}
    </Button>
  </div>
}

function Lamp({ on, busy, down, size = 16 }: { on: boolean; busy?: boolean; down?: boolean; size?: number }) {
  const { t } = useTranslation('main')
  return <span className="gg-own-lamp" data-on={on || undefined} data-busy={busy || undefined} data-down={down || undefined}>
    <Server size={size} />
    {busy !== undefined && <LoadingIndicator size="inline" ariaLabel={t('ownServer.looking')} />}
    <i />
  </span>
}

let pen: CanvasRenderingContext2D | null | undefined

/** The address box. On the server in use it reads as "this is the one", and a tap turns it back into a box. */
export function OwnServerField({ locked }: { locked: boolean }) {
  return ownServerHost() ? <AddressBox locked={locked} /> : null
}

/** Which part of the text is wrong, and whether the trouble is the server's rather than the address. */
const faultAt = (fault: OwnServerState['fault']) =>
  fault === 'refused' ? 'port' : fault === 'no-https' ? 'scheme' : fault === 'not-found' || fault === 'no-gugu' ? 'host' : undefined
const theirFault = (fault: OwnServerState['fault']) => !!fault && !faultAt(fault) && fault !== 'incomplete' && fault !== 'offline'
const halfScheme = (address: string) => /^https?:/i.test(address) || ['https://', 'http://'].some(x => x.startsWith(address.toLowerCase()))

/** The server's arrival plays once, after connecting starts. */
function useArriving(phase: OwnServerState['phase']) {
  const [arriving, setArriving] = useState(false)
  useEffect(() => { if (phase === 'joining') setArriving(true) }, [phase])
  useEffect(() => {
    if (!arriving) return
    const timer = setTimeout(() => setArriving(false), 960)
    return () => clearTimeout(timer)
  }, [arriving])
  return arriving
}

const coversAll = (box: HTMLInputElement) => !!box.value && box.selectionStart === 0 && box.selectionEnd === box.value.length

/** Focuses the box as it opens, and remembers whether the next edit replaces all of it: typing over a fully selected
 *  address is a new address, so a scheme written for the old one goes with it. */
function useAddressTyping(input: RefObject<HTMLInputElement | null>, open: boolean, server: string | null) {
  const composing = useRef(false)
  const whole = useRef(false)
  useLayoutEffect(() => {
    if (!open || server) return
    const box = input.current!
    box.focus({ preventScroll: true })
    box.setSelectionRange(box.value.length, box.value.length)
  }, [input, open, server])
  useEffect(() => {
    const box = input.current!
    const remember = () => { if (!composing.current) whole.current = coversAll(box) }
    box.addEventListener('beforeinput', remember)
    return () => box.removeEventListener('beforeinput', remember)
  }, [input])
  return { composing, whole }
}

/** A long address takes the room of the https:// the app added. */
function useRoom(input: RefObject<HTMLInputElement | null>, address: string, scheme: string, open: boolean) {
  const [room, setRoom] = useState({ tight: false, fits: true })
  useLayoutEffect(() => {
    const box = input.current!
    const field = box.closest('.gg-own-field')!
    pen ??= document.createElement('canvas').getContext('2d')
    if (!pen) return
    pen.font = getComputedStyle(box).font
    const lamp = field.querySelector<HTMLElement>('.gg-own-lamp')!
    const all = field.clientWidth - 24 - lamp.offsetWidth - parseFloat(getComputedStyle(lamp).marginInlineEnd)
    const text = pen.measureText(address).width + 2
    const prefix = pen.measureText(scheme).width
    const tight = text + prefix > all
    setRoom({ tight, fits: text + (tight && scheme === 'https://' ? 0 : prefix) <= all })
  }, [input, address, scheme, open])
  return room
}

/** Once a server is in use the whole box is the button that changes the address. */
function cardProps(server: string | null, locked: boolean, label: (address: string) => string, input: RefObject<HTMLInputElement | null>) {
  if (!server) {
    return {
      onKeyDown: (e: KeyboardEvent) => { if (e.key === 'Escape') leaveAddress() },
      onClick: () => input.current?.focus(),
    }
  }
  const quiet = { title: server, 'data-linked': '', onMouseDown: (e: MouseEvent) => e.preventDefault() }
  if (locked) return { ...quiet, 'data-locked': '' }
  return {
    ...quiet, role: 'button', tabIndex: 0, 'aria-label': label(server),
    onKeyDown: (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); editAddress() } },
    onClick: () => editAddress(),
  }
}

/** A server without HTTPS turns the scheme into the way to say "use http". */
function schemeButton(label: string, input: RefObject<HTMLInputElement | null>) {
  return {
    role: 'button', tabIndex: 0, 'aria-label': label,
    onMouseDown: (e: MouseEvent) => e.preventDefault(),
    onClick: switchToHttp,
    onKeyDown: (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); switchToHttp(); input.current?.focus() } },
  }
}

/** The part of the address that is wrong, underlined. */
function WrongPart({ address, at }: { address: string; at: 'host' | 'port' }) {
  const cut = address.indexOf(':') < 0 ? address.length : address.indexOf(':')
  return <span className="gg-own-mark" aria-hidden><i data-bad={at === 'host' || undefined}>{address.slice(0, cut)}</i><i data-bad={at === 'port' || undefined}>{address.slice(cut)}</i></span>
}

/** What the box reads: the server in use, or what is being typed. */
function shownParts({ server, scheme, address }: OwnServerState) {
  if (!server) return { address, scheme: scheme as string }
  const url = new URL(server)
  return { address: url.host, scheme: `${url.protocol}//` }
}

/** The https:// the app writes for the person; it gives way to a long address. */
function SchemeLabel({ state, scheme, tight, input }: { state: OwnServerState; scheme: string; tight: boolean; input: RefObject<HTMLInputElement | null> }) {
  const { t } = useTranslation('main')
  const { server, own, address, fault } = state
  const offersHttp = state.phase === 'bad' && !server && faultAt(fault) === 'scheme'
  const on = offersHttp || (!tight && (!!server || own || (!!address && !halfScheme(address))))
  return <span className="gg-own-scheme" data-on={on ? '' : undefined} data-own={own ? '' : undefined}
    {...(offersHttp ? schemeButton(t('ownServer.useHttp'), input) : {})}><b>{scheme}</b></span>
}

function AddressText({ state, shown, wrong, input }: { state: OwnServerState; shown: string; wrong: 'host' | 'port' | undefined; input: RefObject<HTMLInputElement | null> }) {
  const { t } = useTranslation('main')
  const { open, server, address, tail, phase } = state
  const [raw, setRaw] = useState<string | null>(null)
  const { composing, whole } = useAddressTyping(input, open, server)
  const take = (value: string) => {
    if (phase === 'joining') return
    setRaw(null)
    typeAddress(value, whole.current)
    whole.current = false
  }
  return <span className="gg-own-host">
    <input ref={input} type="text" inputMode="url" enterKeyHint="go" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
      aria-label={t('ownServer.address')} aria-invalid={(phase === 'bad' && !server) || undefined} data-testid="own-server-url" readOnly={!!server} tabIndex={server ? -1 : 0}
      placeholder="gugu.example.com" value={raw ?? shown}
      onCompositionStart={e => { whole.current = coversAll(e.currentTarget); composing.current = true }}
      onCompositionEnd={e => { composing.current = false; take(e.currentTarget.value) }}
      onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); submitAddress() } }}
      onChange={e => composing.current ? setRaw(e.target.value) : take(e.target.value)} />
    {tail && <span key={tail} className="gg-own-tail" aria-hidden><u>{address}</u>{tail}</span>}
    {wrong && <WrongPart address={address} at={wrong} />}
  </span>
}

function AddressBox({ locked }: { locked: boolean }) {
  const { t } = useTranslation('main')
  const state = useOwnServerState()
  const { open, server, phase, fault } = state
  const bad = phase === 'bad' && !server
  const at = faultAt(fault)
  const input = useRef<HTMLInputElement>(null)
  const arriving = useArriving(phase)
  // The words stay while the line folds away.
  const why = useRef('')
  if (fault) why.current = t(`ownServer.fault.${fault}`)
  const shown = shownParts(state)
  const room = useRoom(input, shown.address, shown.scheme, open)
  const tight = room.tight && state.scheme === 'https://' && !(bad && at === 'scheme')
  const wrong = bad && room.fits && (at === 'host' || at === 'port') ? at : undefined
  return <Fold open={open || !!server} className="gg-own-field-fold">
    <div className="gg-own-field" data-phase={phase} data-at={bad ? at : undefined} data-mark={wrong ? true : undefined} data-testid="own-server-card"
      {...cardProps(server, locked, value => t('ownServer.changeAddress', { address: value }), input)}>
      <Lamp on={!!server || phase === 'found' || phase === 'joining'} busy={phase === 'checking'} down={bad && theirFault(fault)} />
      <SchemeLabel state={state} scheme={shown.scheme} tight={tight} input={input} />
      <AddressText state={state} shown={shown.address} wrong={wrong} input={input} />
      {arriving && <span className="gg-card-arrival" aria-hidden><span className="gg-card-arrival-sheen"><i /></span><EdgeTrace /><span className="gg-card-arrival-halo" /></span>}
    </div>
    <Fold open={bad}>{why.current && <p role={bad ? 'alert' : undefined} className="gg-own-why">{why.current}</p>}</Fold>
  </Fold>
}

const BREATH_MS = 3600
/** A new page's mark goes on breathing where the last one was. */
const breath = () => ({ '--beat': `-${Math.round(performance.now() % BREATH_MS)}ms` }) as CSSProperties

/** A long address breaks after its dots and slashes. */
const ServerAddress = ({ server }: { server: string }) => <>{server.split(/(?<=[./])/).map((part, index) => <Fragment key={index}>{part}<wbr /></Fragment>)}</>

/** The two ways out from the mark. Signing out keeps this server, as it does from Settings; going back to the official one
 * is its own button and says so. ❌ `useAuth()`: the mark is also drawn in the session page's own React root, which has no
 * AuthContext — there its logout answered "failed" and did nothing. */
function ServerExits({ size, close }: { size: 'md' | 'lg'; close: () => void }) {
  const { t } = useTranslation('main')
  const signOut = async () => { close(); return (await logout()).success }
  const leave = async () => { if (await signOut()) await ownServerHost()!.leave() }
  return <>
    <Button variant="secondary" size={size} data-testid="own-server-signout" onClick={() => { void signOut() }}>{t('ownServer.signOut')}</Button>
    <Button variant="ghost" size={size} data-testid="own-server-leave" onClick={() => { void leave() }}>{t('ownServer.leaveForOfficial')}</Button>
  </>
}

/** Always there while the app runs against a self-hosted server; opening it shows which one. */
export function OwnServerButton({ side = 'right', size = 'sm' }: { side?: 'right' | 'bottom'; size?: 'sm' | 'md' }) {
  const { t } = useTranslation('main')
  const server = ownServer()?.url
  const [open, setOpen] = useState(false)
  // A new mount joins the light's rhythm instead of starting it over.
  const [beat] = useState(breath)
  if (!server) return null
  const title = t('ownServer.connected')
  const button = <IconButton size={size} tone="strong" className="gg-own-live" style={beat} data-testid="own-server-mark" aria-label={`${title}: ${server}`} aria-haspopup="dialog">
    <Lamp on size={size === 'md' ? 18 : 16} />
  </IconButton>
  return <Popover.Root open={open} onOpenChange={setOpen}>
    <Hint label={title} side={side}><Popover.Trigger render={button} /></Hint>
    <PopoverContent side={side} align="start" sideOffset={8} className="gg-own-pop" data-testid="own-server-panel">
      <div><Popover.Title className="gg-own-pop-title">{title}</Popover.Title><p><ServerAddress server={server} /></p></div>
      <div className="mt-3 flex flex-col gap-1"><ServerExits size="md" close={() => setOpen(false)} /></div>
    </PopoverContent>
  </Popover.Root>
}

/** The same mark beside a phone page's title; the server comes up from the bottom, within reach of a thumb. */
export function PhoneOwnServerButton({ when = true }: { when?: boolean }) {
  const { t } = useTranslation('main')
  const server = ownServer()?.url
  const [open, setOpen] = useState(false)
  const [beat] = useState(breath)
  if (!server || !when) return null
  const title = t('ownServer.connected')
  return <>
    <span className="gg-own-seat">
      <IconButton size="sm" tone="strong" className="gg-own-live" style={beat} data-testid="own-server-mark" aria-label={`${title}: ${server}`} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <Lamp on size={20} />
      </IconButton>
    </span>
    <Sheet open={open} onClose={() => setOpen(false)} mobileFitContent focusFrame ariaLabel={title} testId="own-server-panel">
      <PhoneBottomSheetHeader title={title} onClose={() => setOpen(false)} />
      <div className="gg-own-sheet">
        <p><ServerAddress server={server} /></p>
        <ServerExits size="lg" close={() => setOpen(false)} />
      </div>
    </Sheet>
  </>
}
