// @@@own-server - connecting to a self-hosted installation from the sign-in screen, and the mark that stays on every
// screen while the app runs against one.
import { ownServer } from '@gugu/core/cloud/ownServer'
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { EdgeTrace } from '@/components/ui/EdgeTrace'
import { IconButton } from '@/components/ui/IconButton'
import { Popover, PopoverContent } from '@/components/ui/Popover'
import { Hint } from '@/components/ui/Tooltip'
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator'
import { Server } from '@/lib/icons'
import { useAuth } from '@/store/auth'
import {
  editAddress, leaveAddress, openAddress, ownServerHost, submitAddress, switchToHttp, typeAddress, useOwnServerForm, useOwnServerState,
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
  return <div className={`gg-own-fold ${className}`} data-shut={open ? undefined : ''} data-still={still ? '' : undefined} inert={!open}><div>{children}</div></div>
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

function AddressBox({ locked }: { locked: boolean }) {
  const { t } = useTranslation('main')
  const { open, server, scheme, address, tail, own, phase, fault } = useOwnServerState()
  const bad = phase === 'bad' && !server
  // Which part of the text is wrong, and whether the trouble is the server's rather than the address.
  const at = fault === 'refused' ? 'port' : fault === 'no-https' ? 'scheme' : fault === 'not-found' || fault === 'no-gugu' ? 'host' : undefined
  const theirs = !!fault && !at && fault !== 'incomplete' && fault !== 'offline'
  const input = useRef<HTMLInputElement>(null)
  const composing = useRef(false)
  const [raw, setRaw] = useState<string | null>(null)
  const [arriving, setArriving] = useState(false)
  useEffect(() => { if (phase === 'joining') setArriving(true) }, [phase])
  useEffect(() => {
    if (!arriving) return
    const timer = setTimeout(() => setArriving(false), 960)
    return () => clearTimeout(timer)
  }, [arriving])
  const shown = open || !!server
  const half = !own && (/^https?:/i.test(address) || ['https://', 'http://'].some(x => x.startsWith(address.toLowerCase())))
  useLayoutEffect(() => {
    if (!open || server) return
    const box = input.current!
    box.focus({ preventScroll: true })
    box.setSelectionRange(box.value.length, box.value.length)
  }, [open, server])
  // Typing over a fully selected address is a new address, so a scheme written for the old one goes with it.
  const whole = useRef(false)
  const covers = () => {
    const box = input.current!
    return !!box.value && box.selectionStart === 0 && box.selectionEnd === box.value.length
  }
  useEffect(() => {
    const box = input.current!
    const remember = () => { if (!composing.current) whole.current = covers() }
    box.addEventListener('beforeinput', remember)
    return () => box.removeEventListener('beforeinput', remember)
  }, [])
  // The words stay while the line folds away.
  const why = useRef('')
  if (fault) why.current = t(`ownServer.fault.${fault}`)
  // A long address takes the room of the https:// the app added.
  const [room, setRoom] = useState({ tight: false, fits: true })
  const tight = room.tight && scheme === 'https://' && !(bad && at === 'scheme')
  const shownAddress = server ? new URL(server).host : address
  const shownScheme = server ? `${new URL(server).protocol}//` : scheme
  useLayoutEffect(() => {
    const box = input.current!
    const field = box.closest('.gg-own-field')!
    pen ??= document.createElement('canvas').getContext('2d')
    if (!pen) return
    pen.font = getComputedStyle(box).font
    const lamp = field.querySelector<HTMLElement>('.gg-own-lamp')!
    const all = field.clientWidth - 24 - lamp.offsetWidth - parseFloat(getComputedStyle(lamp).marginInlineEnd)
    const text = pen.measureText(shownAddress).width + 2
    const prefix = pen.measureText(shownScheme).width
    const isTight = text + prefix > all
    setRoom({ tight: isTight, fits: text + (isTight && shownScheme === 'https://' ? 0 : prefix) <= all })
  }, [shownAddress, shownScheme, open])
  const cut = address.indexOf(':') < 0 ? address.length : address.indexOf(':')
  const mark = bad && room.fits && (at === 'host' || at === 'port')
  const take = (value: string) => {
    if (phase === 'joining') return
    setRaw(null)
    typeAddress(value, whole.current)
    whole.current = false
  }
  const change = () => { if (!locked) editAddress() }
  const schemeButton = bad && at === 'scheme' ? {
    role: 'button', tabIndex: 0, 'aria-label': t('ownServer.useHttp'),
    onMouseDown: (e: React.MouseEvent) => e.preventDefault(),
    onClick: switchToHttp,
    onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); switchToHttp(); input.current?.focus() } },
  } : {}
  return <Fold open={shown} className="gg-own-field-fold">
    <div className="gg-own-field" data-phase={phase} data-at={bad ? at : undefined} data-mark={mark || undefined}
      data-linked={server ? '' : undefined} data-locked={server && locked ? '' : undefined} data-testid="own-server-card" title={server ?? undefined}
      role={server && !locked ? 'button' : undefined} tabIndex={server && !locked ? 0 : undefined}
      aria-label={server && !locked ? t('ownServer.changeAddress', { address: server }) : undefined}
      onKeyDown={e => {
        if (server && !locked && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); change() }
        if (!server && e.key === 'Escape') leaveAddress()
      }}
      onMouseDown={e => { if (server) e.preventDefault() }}
      onClick={() => server ? change() : input.current?.focus()}>
      <Lamp on={!!server || phase === 'found' || phase === 'joining'} busy={phase === 'checking'} down={bad && theirs} />
      <span className="gg-own-scheme" data-on={!tight && (!!server || own || (address && !half)) ? '' : undefined} data-own={own ? '' : undefined} {...schemeButton}><b>{shownScheme}</b></span>
      <span className="gg-own-host">
        <input ref={input} type="text" inputMode="url" enterKeyHint="go" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
          aria-label={t('ownServer.address')} aria-invalid={bad || undefined} data-testid="own-server-url" readOnly={!!server} tabIndex={server ? -1 : 0}
          placeholder="gugu.example.com" value={raw ?? shownAddress}
          onCompositionStart={() => { whole.current = covers(); composing.current = true }}
          onCompositionEnd={e => { composing.current = false; take(e.currentTarget.value) }}
          onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); submitAddress() } }}
          onChange={e => composing.current ? setRaw(e.target.value) : take(e.target.value)} />
        {tail && <span key={tail} className="gg-own-tail" aria-hidden><u>{address}</u>{tail}</span>}
        {mark && <span className="gg-own-mark" aria-hidden><i data-bad={at === 'host' || undefined}>{address.slice(0, cut)}</i><i data-bad={at === 'port' || undefined}>{address.slice(cut)}</i></span>}
      </span>
      {arriving && <span className="gg-card-arrival" aria-hidden><span className="gg-card-arrival-sheen"><i /></span><EdgeTrace /><span className="gg-card-arrival-halo" /></span>}
    </div>
    <Fold open={bad}>{why.current && <p role={bad ? 'alert' : undefined} className="gg-own-why">{why.current}</p>}</Fold>
  </Fold>
}

const BREATH_MS = 3600

/** Always there while the app runs against a self-hosted server; opening it shows which one. */
export function OwnServerButton({ side = 'right', size = 'sm' }: { side?: 'right' | 'bottom'; size?: 'sm' | 'md' }) {
  const { t } = useTranslation('main')
  const server = ownServer()?.url
  const { logout } = useAuth()
  const [open, setOpen] = useState(false)
  // A new mount joins the light's rhythm instead of starting it over.
  const [beat] = useState(() => ({ '--beat': `-${Math.round(performance.now() % BREATH_MS)}ms` }) as CSSProperties)
  if (!server) return null
  const title = t('ownServer.connected')
  const signOut = async () => {
    setOpen(false)
    const result = await logout()
    if (result.success) await ownServerHost()!.leave()
  }
  const button = <IconButton size={size} tone="strong" className="gg-own-live" style={beat} data-testid="own-server-mark" aria-label={`${title}: ${server}`} aria-haspopup="dialog">
    <Lamp on size={size === 'md' ? 18 : 16} />
  </IconButton>
  return <Popover.Root open={open} onOpenChange={setOpen}>
    <Hint label={title} side={side}><Popover.Trigger render={button} /></Hint>
    <PopoverContent side={side} align="start" sideOffset={8} className="gg-own-pop" data-testid="own-server-panel">
      <div><Popover.Title className="gg-own-pop-title">{title}</Popover.Title><p>{server}</p></div>
      <Button variant="secondary" size="md" data-testid="own-server-signout" onClick={() => { void signOut() }}>{t('ownServer.signOut')}</Button>
    </PopoverContent>
  </Popover.Root>
}
