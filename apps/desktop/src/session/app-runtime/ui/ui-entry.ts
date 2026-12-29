import type { ChooseDeviceArgs, ExtensionAgentCard, ExtensionDeviceCard, ExtensionHostContext, ExtensionMember } from '@shared/extensions/bridge-protocol';
import { applyThemeColors } from '../theme-colors';
import { formatCalendarDate } from '@gugu/session-shared/format';
import { FILE_ICON_VIEWBOX, fileMark, folderMark } from '@gugu/session-shared/file-marks';
import tileCss from '@gugu/session-shared/file-tile.css?raw';
import { agentPickerWords, deviceWords, memberPickerWords, ICONS, ICON_SVG_ATTRIBUTES, timePhrase } from './ui-core';
import { attributesOf, type HostElementName } from './ui-elements';

/**
 * `/_gugu/<ver>/ui.js` — the host's components for App pages, loaded right after gugu.js (which writes its tag), with
 * ui.css. Only what plain HTML cannot do, or what needs the host's data.
 * What each element takes is its row in ui-elements.ts.
 *
 * And the theme: `<html data-gugu-theme>` follows `context.themeMode`, which picks the palette in ui.css (gugu.js has set
 * it already, before the first paint, where the host knows it then: `GuguHost.theme`).
 *
 * Insides are drawn in shadow DOM: an App's `render()` (the template's patching redraw) sees only the empty element
 * and never strips the icon or the face as a child it did not write. ui.css sizes and places the elements (the App can
 * change that); `::part(svg | face | img | name | icon | tile | glyph)` reach inside.
 */

type Context = Partial<Pick<ExtensionHostContext, 'locale' | 'themeMode' | 'themeColors' | 'typographyScale' | 'chat' | 'device'>>;
interface PageGugu {
  chats?: { members(args: { chat: string }): Promise<{ members: ExtensionMember[] }> };
  getContext?: () => Promise<Context>;
  onContextChanged?: (handler: (context: Context) => void) => unknown;
  chooseDevice?: (at: ChooseDeviceArgs) => Promise<ExtensionDeviceCard | null>;
  deviceCard?: (deviceId?: string) => Promise<ExtensionDeviceCard | null>;
  chooseMember?: (chat: string, memberId?: string) => Promise<ExtensionMember | null>;
  chooseAgent?: (agentId?: string) => Promise<ExtensionAgentCard | null>;
  agentCard?: (agentId: string) => Promise<ExtensionAgentCard | null>;
  reportError?: (message: string, options?: { level?: 'error' | 'hint' }) => Promise<void>;
}

const host = (): PageGugu | undefined => (window as unknown as { gugu?: PageGugu }).gugu;
const apiVersion = Number(document.querySelector<HTMLScriptElement>('script[data-gugu-api-version]')?.dataset.guguApiVersion ?? 25);

const esc = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const sheet = (css: string) => {
  const s = new CSSStyleSheet();
  s.replaceSync(css);
  return s;
};
const svgOf = (name: string) => {
  const body = ICONS.get(name);
  const attributes = Object.entries(ICON_SVG_ATTRIBUTES.get(name) ?? {}).map(([key, value]) => {
    const attribute = key === 'className' ? 'class' : key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
    return ` ${attribute}="${esc(value)}"`;
  }).join('');
  return body ? `<svg part="svg" viewBox="0 0 24 24" aria-hidden="true"${attributes}>${body}</svg>` : '';
};

// ── The context: one read shared by every element, replaced when the host pushes a new one ───────────────────────────
let current: Promise<Context> | null = null;
function context(): Promise<Context> {
  if (current) return current;
  const reading: Promise<Context> = Promise.resolve()
    .then(() => host()?.getContext?.())
    .then((value) => value ?? {}, () => {
      // This draw can use the fallback. The next one can ask again, unless the host has pushed a newer context.
      if (current === reading) current = null;
      return {};
    });
  current = reading;
  void reading.then((value) => { if (current === reading) setTheme(value); });
  return reading;
}
let requestedMembers: { chatId: string; read: Promise<ExtensionMember[]>; members?: ExtensionMember[] } | null = null;
async function chatMembers(user: string | null): Promise<ExtensionMember[] | undefined> {
  const chat = (await context()).chat;
  if (apiVersion <= 26) return chat?.members;
  if (!chat) return undefined;
  if (requestedMembers?.chatId !== chat.id || (requestedMembers.members && !requestedMembers.members.some((member) => member.id === user))) {
    const reading: NonNullable<typeof requestedMembers> = { chatId: chat.id, read: host()!.chats!.members({ chat: chat.id }).then(({ members }) => members) };
    requestedMembers = reading;
    void reading.read.then((members) => { reading.members = members; }, () => {
      if (requestedMembers === reading) requestedMembers = null;
    });
  }
  return requestedMembers.read;
}
function setTheme({ themeMode, themeColors, typographyScale }: Context): void {
  applyThemeColors(themeColors);
  if (typographyScale) {
    const root = document.documentElement.style;
    root.setProperty('--text-scale', String(typographyScale.body));
    root.setProperty('--title-scale', String(typographyScale.title));
  }
  if ((themeMode === 'light' || themeMode === 'dark') && document.documentElement.dataset.guguTheme !== themeMode) {
    document.documentElement.dataset.guguTheme = themeMode;
  }
}

// ── <gugu-icon> ─────────────────────────────────────────────────────────────────────────────────────────────────────
const iconSheet = sheet(':host{display:inline-block}svg{display:block;width:100%;height:100%}');
const warned = new Set<string>();
class GuguIcon extends HTMLElement {
  static observedAttributes = attributesOf('gugu-icon');
  static get names(): string[] {
    return [...ICONS.keys()];
  }
  connectedCallback(): void {
    this.draw();
  }
  attributeChangedCallback(): void {
    if (this.isConnected) this.draw();
  }
  private draw(): void {
    const root = this.shadowRoot ?? this.attachShadow({ mode: 'open' });
    root.adoptedStyleSheets = [iconSheet];
    const name = this.getAttribute('name') ?? '';
    if (!ICONS.has(name) && !warned.has(name)) {
      warned.add(name);
      const near = [...ICONS.keys()].filter((known) => name && (known.includes(name) || name.includes(known))).slice(0, 6);
      // A hint for the App's author (an agent reads it in the tab's logs), never a failure of the page.
      void host()?.reportError?.(
        `gugu: <gugu-icon name="${name}">: no such icon.${near.length ? ` Close: ${near.join(', ')}.` : ''} All names: customElements.get('gugu-icon').names`,
        { level: 'hint' },
      );
    }
    root.innerHTML = svgOf(name);
    const label = this.getAttribute('label');
    if (label) {
      this.setAttribute('role', 'img');
      this.setAttribute('aria-label', label);
    } else {
      this.setAttribute('aria-hidden', 'true');
    }
  }
}

// ── <gugu-avatar> ───────────────────────────────────────────────────────────────────────────────────────────────────
const SIZES = new Set(['xs', 'sm', 'md', 'lg']);
const avatarSheet = sheet(`
:host { display: inline-flex; align-items: center; min-width: 0; }
.face { position: relative; flex: none; display: grid; place-items: center; border-radius: 50%; background: var(--em-background-3); color: var(--em-foreground-passive); }
.face img { width: 100%; height: 100%; border-radius: 50%; object-fit: cover; display: block; }
.face > svg { width: 62%; height: 62%; }
.xs { width: var(--em-avatar-xs); height: var(--em-avatar-xs); }
.sm { width: var(--em-avatar-sm); height: var(--em-avatar-sm); }
.md { width: var(--em-avatar-md); height: var(--em-avatar-md); }
.lg { width: var(--em-avatar-lg); height: var(--em-avatar-lg); }
.name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
`);
const avatars = new Set<GuguAvatar>();
class GuguAvatar extends HTMLElement {
  static observedAttributes = attributesOf('gugu-avatar');
  private turn = 0;
  connectedCallback(): void {
    avatars.add(this);
    void this.draw();
  }
  disconnectedCallback(): void {
    avatars.delete(this);
  }
  attributeChangedCallback(): void {
    if (this.isConnected) void this.draw();
  }
  async draw(): Promise<void> {
    const turn = ++this.turn;
    const root = this.shadowRoot ?? this.attachShadow({ mode: 'open' });
    root.adoptedStyleSheets = [avatarSheet];
    const user = this.getAttribute('user');
    const members = apiVersion >= 27 && !user ? undefined : await chatMembers(user).catch(() => undefined);
    if (turn !== this.turn) return;
    // Only the chat's members are known here (with their uploaded face or the default face from the stable id).
    // Anyone else is drawn as a neutral figure, named by `label`.
    const member = members?.find((m) => m.id === this.getAttribute('user'));
    const name = member?.name ?? this.getAttribute('label') ?? '';
    const size = SIZES.has(this.getAttribute('size') ?? '') ? this.getAttribute('size')! : 'sm';
    const agent = member?.kind === 'agent';
    const face = member?.avatar ? `<img part="img" src="${esc(member.avatar)}" alt="">` : svgOf('user');
    const showName = this.hasAttribute('name');
    root.innerHTML =
      `<span part="face" class="face ${size}">${face}</span>` +
      (showName ? `<span part="name" class="name">${esc(name)}</span>` : '');
    if (showName) {
      this.removeAttribute('role');
      this.removeAttribute('aria-label');
    } else {
      this.setAttribute('role', 'img');
      this.setAttribute('aria-label', agent ? `${name} (agent)` : name);
    }
  }
}

// ── <gugu-time> ─────────────────────────────────────────────────────────────────────────────────────────────────────
const times = new Set<GuguTime>();
let ticker: ReturnType<typeof setInterval> | null = null;
function when(value: string | null): Date | null {
  if (!value) return null;
  const date = /^\d+$/.test(value) ? new Date(Number(value)) : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}
class GuguTime extends HTMLElement {
  static observedAttributes = attributesOf('gugu-time');
  connectedCallback(): void {
    times.add(this);
    ticker ??= setInterval(() => {
      for (const time of times) void time.draw();
    }, 30_000);
    void this.draw();
  }
  disconnectedCallback(): void {
    times.delete(this);
    if (times.size === 0 && ticker !== null) {
      clearInterval(ticker);
      ticker = null;
    }
  }
  attributeChangedCallback(): void {
    if (this.isConnected) void this.draw();
  }
  async draw(): Promise<void> {
    const root = this.shadowRoot ?? this.attachShadow({ mode: 'open' });
    const { locale } = await context();
    const zh = String(locale ?? navigator.language).toLowerCase().startsWith('zh');
    const date = when(this.getAttribute('datetime'));
    root.innerHTML = date
      ? `<time datetime="${esc(date.toISOString())}" title="${esc(formatCalendarDate(date, zh ? 'zh-CN' : 'en-US', { includeYear: true }))}">${esc(timePhrase(date, new Date(), zh))}</time>`
      : '';
  }
}

// ── <gugu-empty> ────────────────────────────────────────────────────────────────────────────────────────────────────
const emptySheet = sheet(`
:host { display: flex; }
.icon { display: block; width: var(--em-icon-lg); height: var(--em-icon-lg); margin-bottom: var(--em-spacing-xs); color: var(--em-foreground-passive); }
.icon svg { display: block; width: 100%; height: 100%; }
::slotted(strong) { color: var(--em-foreground); font-weight: 500; }
::slotted(small) { color: var(--em-foreground-muted); }
`);
class GuguEmpty extends HTMLElement {
  static observedAttributes = attributesOf('gugu-empty');
  connectedCallback(): void {
    this.draw();
  }
  attributeChangedCallback(): void {
    if (this.isConnected) this.draw();
  }
  private draw(): void {
    const root = this.shadowRoot ?? this.attachShadow({ mode: 'open' });
    root.adoptedStyleSheets = [emptySheet];
    const icon = this.getAttribute('icon');
    root.innerHTML = `${icon && ICONS.has(icon) ? `<span class="icon" part="icon">${svgOf(icon)}</span>` : ''}<slot></slot>`;
  }
}

// ── <gugu-file-mark> ────────────────────────────────────────────────────────────────────────────────────────────────
// The host's own icons and tile (`file-marks.ts`, `file-tile.css`): a file looks the same in an App as on the host.
// Drawn in its colour (`--em-file-<colour>`); with `tile`, on the same colour's wash. With `folder` (`open`): a folder
// (API 63), drawn in currentColor so an App's own CSS can colour it (ui.css gives it --em-file-mute).
const fileMarkSheet = sheet(`:host{display:inline-block}svg{display:block;width:100%;height:100%}${tileCss}`);
class GuguFileMark extends HTMLElement {
  static observedAttributes = attributesOf('gugu-file-mark');
  connectedCallback(): void {
    this.draw();
  }
  attributeChangedCallback(): void {
    if (this.isConnected) this.draw();
  }
  private draw(): void {
    const root = this.shadowRoot ?? this.attachShadow({ mode: 'open' });
    root.adoptedStyleSheets = [fileMarkSheet];
    const folder = this.hasAttribute('folder');
    const mark = folder ? folderMark(this.hasAttribute('open')) : fileMark(this.getAttribute('name') ?? '', this.getAttribute('mime') ?? undefined);
    const color = folder ? 'currentColor' : mark.color.replace('--file-', '--em-file-');
    const glyph = (cls: string) => `<svg part="glyph" class="${cls}" viewBox="${FILE_ICON_VIEWBOX}" fill="none" aria-hidden="true">${mark.body}</svg>`;
    root.innerHTML = this.hasAttribute('tile')
      ? `<span part="tile" class="gg-file-tile" style="--gg-file-tile: ${color}; --gg-file-tile-wash: var(--em-file-tile-wash)">${glyph('gg-file-tile-glyph')}</span>`
      : `<span part="mark" style="display:contents;color:${color}">${glyph('')}</span>`;
    this.setAttribute('aria-hidden', 'true');
    this.dataset.fileIcon = mark.id;
  }
}

// ── <gugu-device-picker> ────────────────────────────────────────────────────────────────────────────────────────────
// The page holds only the pressed box and the picked computer (`context.device`, or with `own` its `value`); the list is the
// host's, drawn over the page.
const deviceSheet = sheet(`
:host { display: inline-flex; }
button { display: inline-flex; align-items: center; gap: 6px; min-width: 0; max-width: 100%; height: 28px; padding: 0 8px; border: 0;
  border-radius: var(--em-radius-control); background: transparent; color: inherit; font: inherit; cursor: pointer; }
button:hover, button[aria-expanded='true'] { background: var(--em-hover); }
button:active { background: var(--em-press); }
button:focus-visible { outline: 2px solid var(--em-accent-9); outline-offset: 1px; }
svg { flex: none; width: 14px; height: 14px; }
.name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.offline { flex: none; color: var(--em-foreground-muted); }
`);
const devicePickers = new Set<GuguDevicePicker>();
class GuguDevicePicker extends HTMLElement {
  static observedAttributes = attributesOf('gugu-device-picker');
  private picked: string | undefined;
  private drawn = false;
  private turn = 0;
  /** With `own`: the computer it shows, `null` when that one is gone, `undefined` while unread. */
  private card: ExtensionDeviceCard | null | undefined;
  private get own(): boolean { return this.hasAttribute('own'); }
  /** `device:<id>` of the picked computer; undefined: this one. */
  get value(): string | undefined { return this.own ? this.getAttribute('value') || undefined : this.picked; }
  set value(deviceId: string | null | undefined) {
    if (deviceId) this.setAttribute('value', deviceId);
    else this.removeAttribute('value');
  }
  get device(): ExtensionDeviceCard | null { return (this.own && this.card) || null; }
  connectedCallback(): void {
    devicePickers.add(this);
    void this.read();
  }
  disconnectedCallback(): void {
    devicePickers.delete(this);
  }
  attributeChangedCallback(): void {
    if (!this.isConnected || (this.value && this.card?.id === this.value)) return;
    this.card = undefined;
    void this.read();
  }
  /** With `own`, reads the computer of `value` again (computers go on and off); draws. */
  async read(): Promise<void> {
    const turn = ++this.turn;
    void this.draw();
    if (!this.own || !host()?.deviceCard) return;
    try {
      const card = await host()!.deviceCard!(this.value);
      if (turn !== this.turn) return;
      this.card = card;
      void this.draw();
    } catch (error) {
      // Kept as it was; why is said to the App's author.
      void host()?.reportError?.(`gugu: <gugu-device-picker>: ${error instanceof Error ? error.message : String(error)}`, { level: 'hint' });
    }
  }
  async draw(): Promise<void> {
    const { device: ofApp, locale } = await context();
    // A phone has no list to open, and no computer of its own to stand for.
    this.hidden = !host()?.chooseDevice;
    if (this.hidden) return;
    const words = deviceWords(locale?.startsWith('zh') ?? false);
    const device = this.own ? this.card : ofApp;
    // Its own pick, read and not among the person's computers: said so. This computer is called so, whichever way it was named.
    const name = this.own && this.value && device === null ? words.gone : device && !(this.own && this.card?.thisComputer) ? device.name : words.here;
    let button = this.shadowRoot?.querySelector('button');
    if (!button) {
      const root = this.attachShadow({ mode: 'open' });
      root.adoptedStyleSheets = [deviceSheet];
      button = root.appendChild(document.createElement('button'));
      button.type = 'button';
      button.part.add('button');
      button.ariaHasPopup = 'menu';
      button.ariaExpanded = 'false';
      button.addEventListener('click', () => void this.choose());
    }
    button.innerHTML = `${svgOf('monitor')}<span part="name" class="name">${esc(name)}</span>` +
      (device && !device.online ? `<span class="offline">${words.offline}</span>` : '') + svgOf('chevron-down');
    button.title = name;
    if (this.own) return;
    const changed = this.drawn && this.picked !== device?.id;
    this.drawn = true;
    this.picked = device?.id;
    if (changed) this.dispatchEvent(new Event('change', { bubbles: true }));
  }
  private async choose(): Promise<void> {
    const button = this.shadowRoot!.querySelector('button')!;
    const { x, y, width, height } = button.getBoundingClientRect();
    button.ariaExpanded = 'true';
    try {
      const picked = await host()!.chooseDevice!({ x, y, width, height, viewport: window.innerWidth,
        ...(this.own ? { own: true, ...(this.value ? { value: this.value } : {}) } : {}) });
      if (!this.own || !picked) return;
      const changed = picked.id !== this.value;
      this.turn++;
      this.card = picked;
      this.value = picked.id;
      void this.draw();
      if (changed) this.dispatchEvent(new Event('change', { bubbles: true }));
    } catch (error) {
      void host()?.reportError?.(error instanceof Error ? error.message : String(error));
    } finally {
      button.ariaExpanded = 'false';
    }
  }
}

// ── <gugu-agent-picker>, <gugu-member-picker> ───────────────────────────────────────────────────────────────────────
// One button for one pick of one: the page holds `value`; the sheet behind the press is the host's, and so is what is
// shown of `value`.
const personPickerSheet = sheet(`
:host { display: inline-flex; min-width: 0; max-width: 100%; }
button { display: inline-flex; align-items: center; gap: 6px; min-width: 0; max-width: 100%; min-height: 32px; padding: 4px 8px;
  border: 1px solid var(--em-border); border-radius: var(--em-radius-control); background: transparent; color: inherit; font: inherit; cursor: pointer; }
button:hover, button[aria-expanded='true'] { background: var(--em-hover); }
button:active { background: var(--em-press); }
button:focus-visible { outline: 2px solid var(--em-accent-9); outline-offset: 1px; }
.face { flex: none; display: grid; place-items: center; width: var(--em-avatar-sm); height: var(--em-avatar-sm); border-radius: 50%;
  background: var(--em-background-3); color: var(--em-foreground-passive); }
.face img { width: 100%; height: 100%; border-radius: 50%; object-fit: cover; display: block; }
.face > svg { width: 62%; height: 62%; }
.name { flex: 0 1 auto; min-width: 2em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.where { flex: 0 2 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--em-foreground-muted); }
.where.kind { flex: none; }
.chevron { flex: none; width: 14px; height: 14px; color: var(--em-foreground-passive); }
.offline .face { opacity: 0.45; }
`);
/** What a picker's button shows: a face (`icon` without an image), a name and, beside it, what else is worth a word. */
interface Shown { image?: string | null; icon: string; name: string; where: string; whereClass?: string; offline?: boolean; disabled?: boolean }
const personPickers = new Set<PersonPicker<unknown>>();
abstract class PersonPicker<Picked> extends HTMLElement {
  private turn = 0;
  /** What is read of `value`: `null` when it is gone, `undefined` while unread. */
  protected found: Picked | null | undefined;
  protected abstract idOf(picked: Picked): string;
  /** Whether this host has the sheet: a host without it leaves the element empty. */
  protected abstract canChoose(): boolean;
  /** What must be known before `value` can be read or picked. */
  protected async prepare(): Promise<void> {}
  /** Reads `value`; undefined: it cannot be read here. */
  protected abstract lookUp(value: string): Promise<Picked | null> | undefined;
  /** Opens the host's sheet; undefined: there is nothing to pick from. */
  protected abstract ask(): Promise<Picked | null> | undefined;
  protected abstract shown(picked: Picked | null | undefined, zh: boolean): Shown;
  get value(): string | undefined { return this.getAttribute('value') || undefined; }
  set value(id: string | null | undefined) {
    if (id) this.setAttribute('value', id);
    else this.removeAttribute('value');
  }
  connectedCallback(): void {
    personPickers.add(this);
    void this.read();
  }
  disconnectedCallback(): void {
    personPickers.delete(this);
  }
  attributeChangedCallback(name: string): void {
    if (!this.isConnected || (name === 'value' && this.value && this.found && this.idOf(this.found) === this.value)) return;
    this.found = undefined;
    void this.read();
  }
  /** Reads `value` again (names, faces, rosters and whether a computer is on change) and draws. */
  async read(): Promise<void> {
    const turn = ++this.turn;
    await this.prepare();
    if (turn !== this.turn) return;
    const value = this.value;
    void this.draw();
    try {
      const reading = value ? this.lookUp(value) : undefined;
      if (!reading) return;
      const found = await reading;
      if (turn !== this.turn) return;
      this.found = found;
      void this.draw();
    } catch (error) {
      // Kept as it was; why is said to the App's author.
      void host()?.reportError?.(`gugu: <${this.localName}>: ${error instanceof Error ? error.message : String(error)}`, { level: 'hint' });
    }
  }
  async draw(): Promise<void> {
    const { locale } = await context();
    this.hidden = !this.canChoose();
    if (this.hidden) return;
    let button = this.shadowRoot?.querySelector('button');
    if (!button) {
      const root = this.attachShadow({ mode: 'open' });
      root.adoptedStyleSheets = [personPickerSheet];
      button = root.appendChild(document.createElement('button'));
      button.type = 'button';
      button.part.add('button');
      button.ariaHasPopup = 'dialog';
      button.ariaExpanded = 'false';
      button.addEventListener('click', () => void this.choose());
    }
    const { image, icon, name, where, whereClass, offline, disabled } = this.shown(this.value ? this.found : undefined, locale?.startsWith('zh') ?? false);
    button.disabled = disabled ?? false;
    button.classList.toggle('offline', offline ?? false);
    button.innerHTML = `<span part="face" class="face">${image ? `<img src="${esc(image)}" alt="">` : svgOf(icon)}</span>` +
      `<span part="name" class="name">${esc(name)}</span>` +
      (where ? `<span part="where" class="where${whereClass ? ` ${whereClass}` : ''}">${esc(where)}</span>` : '') +
      svgOf('chevron-down').replace('<svg', '<svg class="chevron"');
    button.title = [name, where].filter(Boolean).join(' · ');
  }
  private async choose(): Promise<void> {
    const button = this.shadowRoot!.querySelector('button')!;
    button.ariaExpanded = 'true';
    try {
      const picked = await this.ask();
      if (!picked) return;
      const changed = this.idOf(picked) !== this.value;
      this.turn++;
      this.found = picked;
      this.value = this.idOf(picked);
      void this.draw();
      if (changed) this.dispatchEvent(new Event('change', { bubbles: true }));
    } catch (error) {
      void host()?.reportError?.(error instanceof Error ? error.message : String(error));
    } finally {
      button.ariaExpanded = 'false';
    }
  }
}

class GuguAgentPicker extends PersonPicker<ExtensionAgentCard> {
  static observedAttributes = attributesOf('gugu-agent-picker');
  get agent(): Omit<ExtensionAgentCard, 'face'> | null {
    if (!this.found) return null;
    const { face: _face, ...agent } = this.found;
    return agent;
  }
  protected idOf(card: ExtensionAgentCard): string { return card.agentId; }
  protected canChoose(): boolean { return !!host()?.chooseAgent; }
  protected lookUp(value: string): Promise<ExtensionAgentCard | null> | undefined { return host()?.agentCard?.(value); }
  protected ask(): Promise<ExtensionAgentCard | null> { return host()!.chooseAgent!(this.value); }
  protected shown(card: ExtensionAgentCard | null | undefined, zh: boolean): Shown {
    const words = agentPickerWords(zh);
    return {
      image: card?.face, icon: 'bot', offline: card?.online === false,
      name: !this.value ? words.choose : card ? card.name : card === null ? words.gone : words.unread,
      where: card ? [card.thisComputer ? deviceWords(zh).here : card.computer, card.online ? null : deviceWords(zh).offline].filter(Boolean).join(' · ') : '',
    };
  }
}

class GuguMemberPicker extends PersonPicker<ExtensionMember> {
  static observedAttributes = attributesOf('gugu-member-picker');
  private chatId: string | undefined;
  get member(): Omit<ExtensionMember, 'avatar'> | null {
    if (!this.found) return null;
    const { avatar: _avatar, ...member } = this.found;
    return member;
  }
  protected idOf(member: ExtensionMember): string { return member.id; }
  protected canChoose(): boolean { return !!host()?.chooseMember; }
  protected async prepare(): Promise<void> { this.chatId = this.getAttribute('chat') || (await context()).chat?.id; }
  protected lookUp(value: string): Promise<ExtensionMember | null> | undefined {
    const chat = this.chatId;
    if (!chat) return undefined;
    return host()?.chats?.members({ chat }).then(({ members }) => members.find((member) => member.id === value) ?? null);
  }
  protected ask(): Promise<ExtensionMember | null> | undefined {
    const chat = this.chatId;
    // A pick from the chat it showed, if it has been given another one meanwhile, is no pick.
    return chat ? host()!.chooseMember!(chat, this.value).then((picked) => (chat === this.chatId ? picked : null)) : undefined;
  }
  protected shown(found: ExtensionMember | null | undefined, zh: boolean): Shown {
    const words = memberPickerWords(zh);
    return {
      image: found?.avatar, icon: 'user', disabled: !this.chatId,
      name: !this.chatId ? words.noChat : !this.value ? words.choose : found ? found.name : found === null ? words.gone : words.unread,
      where: found?.kind === 'agent' ? words.agent : '', whereClass: 'kind',
    };
  }
}

const ELEMENTS: Record<HostElementName, CustomElementConstructor> = {
  'gugu-icon': GuguIcon,
  'gugu-avatar': GuguAvatar,
  'gugu-time': GuguTime,
  'gugu-empty': GuguEmpty,
  'gugu-file-mark': GuguFileMark,
  'gugu-device-picker': GuguDevicePicker,
  'gugu-agent-picker': GuguAgentPicker,
  'gugu-member-picker': GuguMemberPicker,
};

function install(): void {
  if (customElements.get('gugu-icon')) return;
  for (const [name, element] of Object.entries(ELEMENTS)) customElements.define(name, element);
  void context();
  // The host pushes a new context when the theme, the language or the members change: everything follows.
  host()?.onContextChanged?.((next) => {
    current = Promise.resolve(next ?? {});
    setTheme(next ?? {});
    for (const avatar of avatars) void avatar.draw();
    for (const time of times) void time.draw();
    for (const picker of devicePickers) void picker.read();
    for (const picker of personPickers) void picker.read();
  });
  // A computer goes on and off without the page hearing of it: what a picker shows is read again now and then.
  setInterval(() => {
    for (const picker of personPickers) if (picker instanceof GuguAgentPicker) void picker.read();
    for (const picker of devicePickers) if (picker.hasAttribute('own')) void picker.read();
  }, 30_000);
}

install();
