/** What an organization brand replaces in the real pages, and that clearing it brings the app own look back. */
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { until } from '../../../../../../../tests/support/awaitCondition';
import { Illustration } from '@/components/ui/Illustration';
import { setBrand, type Brand } from '@/lib/brand';
import { setBrandViews } from '@/lib/brand-react';
import { chooseThemePack, setUnchosenAccent, applyThemePackSlots, DEFAULT_THEME_PACK_ID } from '../../lib/theme/theme-pack-store';
import '@/i18n/registerMainCatalog';
import '@/styles/tokens.css';

vi.mock('@/lib/auth', () => ({ authService: {} }));
vi.mock('@/lib/sessionCoordinator', () => ({ sessionCoordinator: {} }));
vi.mock('@/lib/googleLogin', () => ({ googleLogin: { available: false, subscribe: () => () => {}, getSnapshot: () => idle } }));
const idle = { phase: 'idle', busy: false };
const { LoginPage } = await import('@/pages/LoginPage');

const LOGO = 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>';
const own: Brand = { name: 'Northwind', slogan: 'Ship it together', word: '', logo: LOGO, logoDark: null, accent: null, emptyBare: false };

let host: HTMLElement, root: Root;
function mount(node: React.ReactNode) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  root.render(node);
}
const q = <T extends Element = HTMLElement>(selector: string) => host.querySelector<T>(selector);

beforeEach(() => localStorage.clear());
afterEach(() => {
  root.unmount();
  host.remove();
  setBrand(null);
  setBrandViews({});
  setUnchosenAccent(null);
});

describe('organization brand', () => {
  it('gives a dark part of a light app the dark colours, for a preview of the other theme', () => {
    const background = (element: Element) => getComputedStyle(element).getPropertyValue('--bg').trim();
    const rootTheme = document.documentElement.dataset.theme;
    document.documentElement.dataset.theme = 'dark';
    const dark = background(document.documentElement);
    document.documentElement.dataset.theme = 'light';
    mount(<div data-theme="dark" />);
    const part = document.createElement('div');
    part.dataset.theme = 'dark';
    host.append(part);
    expect(background(part)).toBe(dark);
    expect(background(part)).not.toBe(background(document.documentElement));
    if (rootTheme) document.documentElement.dataset.theme = rootTheme;
    else delete document.documentElement.dataset.theme;
  });

  it('puts the mark and the line on the sign-in page, and hands the left side to the edition', async () => {
    mount(<LoginPage />);
    await until('the page is up', () => q('.gugu-auth-brand-copy') !== null);
    const ownLine = q('.gugu-auth-brand-line')!.textContent;
    expect(q('.gugu-auth-brand-sub')).not.toBeNull();

    setBrand(own);
    await until('the line follows', () => q('.gugu-auth-brand-line')?.textContent === 'Ship it together');
    expect(q('.gugu-auth-brand-sub')).toBeNull();
    expect(q<HTMLImageElement>('img[data-brand]')!.getAttribute('src')).toBe(LOGO);

    setBrandViews({ LoginSide: ({ copy }) => <div data-own-side>{copy}</div> });
    setBrand({ ...own });
    await until('the edition side is drawn', () => q('[data-own-side] .gugu-auth-brand-copy') !== null);

    setBrand(null);
    await until('ours is back', () => q('.gugu-auth-brand-line')?.textContent === ownLine);
    expect(q('[data-own-side]')).toBeNull();
  });

  it('replaces or hides an empty page picture', async () => {
    mount(<Illustration name="no-agents" />);
    await until('our drawing is up', () => q('canvas') !== null);

    setBrandViews({ EmptyPicture: ({ className }) => <div data-own-picture className={className} /> });
    setBrand(own);
    await until('their picture takes the box', () => q('[data-own-picture]') !== null);
    expect(q('canvas')).toBeNull();

    setBrand({ ...own, emptyBare: true });
    await until('no picture at all', () => host.childElementCount === 0);
  });

  it('colours buttons only for a member who never chose a theme', () => {
    mount(null);
    const primary = () => getComputedStyle(document.documentElement).getPropertyValue('--primary').trim();
    document.documentElement.dataset.theme = 'light';
    applyThemePackSlots();
    const ours = primary();
    setUnchosenAccent({ light: { fill: '#0f766e', ink: '#ffffff' }, dark: { fill: '#5eead4', ink: '#0a0a0a' } });
    applyThemePackSlots();
    expect(primary()).toBe('#0f766e');
    chooseThemePack(DEFAULT_THEME_PACK_ID);
    expect(primary()).not.toBe('#0f766e');
    expect(ours).not.toBe('#0f766e');
    delete document.documentElement.dataset.theme;
  });
});
