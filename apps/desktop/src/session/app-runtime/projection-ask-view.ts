import type { ProjectionAsk, ProjectionMenuItem } from '@shared/extensions/projection-ask';
import { browserPageAskWords } from '@shared/browser-page-feedback';

const CARD = 'box-sizing:border-box;position:absolute;z-index:2;border:1px solid var(--border, GrayText);border-radius:var(--radius-surface, 12px);background:var(--popover, Canvas);color:var(--fg, CanvasText);font:var(--font-body, 14px)/1.45 var(--font-family-system, system-ui);box-shadow:var(--shadow-lift, none);cursor:default;user-select:none';
const BUTTON = 'font:inherit;border:1px solid var(--border, GrayText);border-radius:var(--radius-control, 8px);padding:4px 14px;background:transparent;color:inherit;cursor:pointer';

/** The dialog or menu a watched page shows its viewer, drawn on the picture: the picture keeps the keyboard under it. */
export function installProjectionAsk(surface: HTMLElement, options: {
  answer(id: string, choice: string): void;
  /** Where on the surface the person last pressed, for a menu. */
  pressed(): { x: number; y: number };
  /** Puts the picture shown on the viewer's clipboard. */
  copyPicture(): void;
  /** Says on the picture what will not happen here. */
  tell(words: string): void;
  report(error: unknown): void;
}) {
  const words = () => browserPageAskWords(document.documentElement.lang || navigator.language);
  let box: HTMLElement | null = null, current: ProjectionAsk | null = null;
  const remove = () => { box?.remove(); box = null; current = null; };
  const answer = (choice: string) => {
    const id = current?.id;
    remove();
    if (id) options.answer(id, choice);
  };
  const button = (label: string, style: string, run: () => void) => {
    const element = document.createElement('button');
    element.type = 'button';
    element.textContent = label;
    element.style.cssText = style;
    element.addEventListener('click', run);
    return element;
  };
  const card = (style: string) => {
    const element = document.createElement('div');
    element.dataset.projectionAsk = '';
    element.style.cssText = `${CARD};${style}`;
    // Presses here are not presses on the page, and take the keyboard from nothing.
    element.addEventListener('pointerdown', event => { event.preventDefault(); event.stopPropagation(); });
    for (const type of ['pointerup', 'pointermove', 'wheel'] as const) element.addEventListener(type, event => event.stopPropagation());
    return element;
  };
  const dialog = (ask: Extract<ProjectionAsk, { kind: 'alert' | 'confirm' | 'leave' }>) => {
    const copy = words().dialog;
    const element = card('left:50%;top:12px;transform:translateX(-50%);width:min(360px, calc(100% - 16px));padding:12px 14px');
    element.setAttribute('role', 'alertdialog');
    const title = document.createElement('div'), message = document.createElement('div'), row = document.createElement('div');
    title.style.cssText = 'font-weight:600;overflow-wrap:anywhere';
    title.textContent = ask.kind === 'leave' ? copy.leaveTitle : ask.site ? copy.says.replace('{site}', () => ask.site) : copy.pageSays;
    // The page's own words, under who says them.
    message.style.cssText = 'margin-top:6px;max-height:8em;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere';
    message.textContent = ask.kind === 'leave' ? copy.leaveDetail : ask.message;
    row.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;margin-top:12px';
    if (ask.kind !== 'alert') row.append(button(copy.cancel, BUTTON, () => answer('cancel')));
    row.append(button(ask.kind === 'leave' ? copy.leave : copy.ok,
      `${BUTTON};background:var(--fg, CanvasText);color:var(--bg, Canvas);border-color:var(--fg, CanvasText)`, () => answer('ok')));
    element.append(title, message, row);
    return element;
  };
  const menu = (ask: Extract<ProjectionAsk, { kind: 'menu' }>) => {
    const copy = words();
    const labels: Record<ProjectionMenuItem['id'], string> = {
      'copy': copy.copy, 'copy-link': copy.copyLink, 'copy-image-url': copy.copyImage,
      'open-link': copy.openLink, 'open-image': copy.openImage, 'reload': copy.reload,
    };
    const element = card('min-width:160px;padding:4px');
    element.setAttribute('role', 'menu');
    const row = (label: string, run: () => void) => {
      const item = button(label, 'display:block;width:100%;text-align:left;font:inherit;border:0;border-radius:var(--radius-control, 8px);padding:6px 10px;background:transparent;color:inherit;cursor:pointer', run);
      item.setAttribute('role', 'menuitem');
      element.append(item);
    };
    for (const item of ask.items) {
      row(labels[item.id], () => {
        if (!('text' in item)) return answer(item.id);
        void navigator.clipboard.writeText(item.text).catch(options.report);
        answer('cancel');
      });
    }
    row(copy.copyPicture, () => { options.copyPicture(); answer('cancel'); });
    return element;
  };
  // A press beside an open menu closes it, and is not a press on the page.
  surface.addEventListener('pointerdown', event => {
    if (current?.kind !== 'menu' || box?.contains(event.target as Node)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    answer('cancel');
  }, { capture: true });
  return {
    show(ask: ProjectionAsk | null) {
      if (ask?.kind === 'copy') {
        if (ask.text === null) options.tell(words().copyTooLarge);
        else void navigator.clipboard.writeText(ask.text).catch(options.report);
        return;
      }
      if (ask?.kind === 'file' || ask?.kind === 'print' || ask?.kind === 'download') {
        const copy = words();
        options.tell(ask.kind === 'download' ? copy.download.replace('{name}', () => ask.name) : copy[ask.kind]);
        return;
      }
      remove();
      if (!ask) return;
      current = ask;
      box = ask.kind === 'menu' ? menu(ask) : dialog(ask);
      surface.append(box);
      if (ask.kind !== 'menu') return;
      const at = options.pressed();
      box.style.left = `${Math.max(0, Math.min(at.x, surface.clientWidth - box.offsetWidth))}px`;
      box.style.top = `${Math.max(0, Math.min(at.y, surface.clientHeight - box.offsetHeight))}px`;
    },
    /** True when the key answered what is shown, and is not for the page. */
    key(event: KeyboardEvent): boolean {
      if (!current || (event.key !== 'Escape' && (event.key !== 'Enter' || current.kind === 'menu'))) return false;
      answer(event.key === 'Enter' || current.kind === 'alert' ? 'ok' : 'cancel');
      return true;
    },
  };
}
