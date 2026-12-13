import { createChatContext, createChatState } from '@gugu/session-chat-ui';
import { AgentConversationView } from '@renderer/lib/chat/agent-conversation-view';
import { ImagePreviewProvider } from '@/components/ImagePreviewProvider';
import { Markdown } from '@/components/markdown/Markdown';
import { AUTOMATION_TEST_IDS as ids } from '@/lib/automationDom';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it } from 'vitest';
import { cdp, page, userEvent } from 'vitest/browser';
import { until } from '../../../../../../../tests/support/awaitCondition';
import '@/styles/tokens.css';
import '@renderer/index.css';
import '@gugu/session-shared/markdown.css';
import '@renderer/lib/stores/app-state';

const FENCE = `\`\`\`svg
<svg viewBox="0 0 400 200" onload="parent.__svgViewerRan = true">
  <path d="M20 165h360" stroke="var(--fg)" opacity=".25"/>
  <path d="M25 150 C70 150 80 130 135 128 S220 100 260 93 S324 66 375 35" fill="none" stroke="var(--c1)" stroke-width="7" stroke-linecap="round"/>
  <text x="20" y="40" font-size="22" fill="var(--fg)">Contributions</text>
</svg>
\`\`\`

\`\`\`svg
<svg viewBox="0 0 20 20"><path></svg>
\`\`\``;

let clean = () => {};
const previousTheme = document.documentElement.dataset.theme;
afterEach(async () => {
  clean();
  if (previousTheme) document.documentElement.dataset.theme = previousTheme;
  else delete document.documentElement.dataset.theme;
  await cdp().send('Emulation.setEmulatedMedia', { features: [] });
});

function content(transcript: boolean) {
  if (!transcript) return { view: <Markdown trust="chat" content={FENCE} />, dispose: () => {} };
  const context = createChatContext({ locale: () => 'en-US', layout: { preset: 'double', agentConversation: true, userGutter: 0 } });
  const state = createChatState(context);
  state.transcript.history.seed([{ id: 'turn', seq: 1, initiator: 'user', outcome: { kind: 'done' }, items: [
    { kind: 'message', id: 'chart', seq: 0, role: 'assistant', text: FENCE },
  ] }]);
  return { view: <AgentConversationView context={context} state={state} />, dispose: () => { state.dispose(); context.dispose(); } };
}

async function capture(theme: string, transcript: boolean, view: string) {
  const stage = import.meta.env.VITE_HTML_RENDER_CAPTURE;
  if (stage) await page.screenshot({ path: `__screenshots__/svg-figure-${stage}-${theme}-${transcript ? 'transcript' : 'chat'}-${view}.png` });
}

it.each([
  ['light', false], ['dark', false], ['light', true], ['dark', true],
] as const)('opens the safe SVG in the shared viewer: %s, transcript=%s', async (theme, transcript) => {
  await page.viewport(960, 700);
  await cdp().send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  document.documentElement.dataset.theme = theme;
  const host = document.body.appendChild(document.createElement('div'));
  host.style.cssText = `position:fixed;inset:0;width:650px;height:600px;display:flex;flex-direction:column;background:var(--bg);color:var(--fg)`;
  const root = createRoot(host);
  const { view, dispose } = content(transcript);
  root.render(<ImagePreviewProvider>{view}</ImagePreviewProvider>);
  clean = () => { root.unmount(); dispose(); host.remove(); };
  const figures = () => [...host.querySelectorAll<HTMLElement>('[data-gg-figure="svg"]')];
  await until('the SVG is drawn and the malformed SVG is marked', () => figures().length === 2 && !!figures()[0]!.querySelector('img') && figures()[1]!.hasAttribute('data-failed'));
  // The first paint sizes the SVG synchronously. The real viewer binds once Markdown's shared caches finish loading.
  await until('the drawn SVG opens as a button', () => figures()[0]?.getAttribute('role') === 'button');
  await capture(theme, transcript, 'inline');
  const [chart, malformed] = figures();
  expect(chart!.getAttribute('role')).toBe('button');
  expect(chart!.tabIndex).toBe(0);
  expect(malformed!.getAttribute('role')).toBeNull();
  expect(malformed!.tabIndex).toBe(-1);
  if (transcript) {
    chart!.focus({ preventScroll: true });
    await userEvent.keyboard(' ');
  } else await page.elementLocator(chart!).click();

  const preview = () => document.querySelector<HTMLElement>(`[data-testid="${ids.imagePreviewOverlay}"]`);
  await until('the shared viewer displays the SVG image', () => !!preview()?.querySelector('img.pswp__img'));
  const image = preview()!.querySelector<HTMLImageElement>('img.pswp__img')!;
  await image.decode();
  expect(image.src).toMatch(/^data:image\/svg\+xml/);
  expect(image.naturalWidth).toBe(432); // includes the viewer's margin
  const context = document.createElement('canvas').getContext('2d')!;
  context.drawImage(image, 0, 0);
  const [r, g, b, a] = context.getImageData(1, 1, 1, 1).data;
  expect(a).toBe(255);
  expect((r! + g! + b!) / 3 > 128).toBe(theme === 'light');
  expect((window as Window & { __svgViewerRan?: boolean }).__svgViewerRan).toBeUndefined();
  await capture(theme, transcript, 'expanded');
});
