import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import type { AuthStatusModelState } from '@gugu/session-core/workspace-server/agent-config';
import { AgentSignInModal } from '@renderer/features/settings/agents-page/AgentSignInModal';
import { Dialog, DialogContent } from '@renderer/lib/ui/dialog';
import { zhCNCapabilityMessages } from '@renderer/localization/messages-capabilities';
import '@/styles/tokens.css';
import '@renderer/index.css';

const fixture = vi.hoisted(() => ({ follow: vi.fn(), open: vi.fn(), stopped: vi.fn() }));
vi.mock('@renderer/lib/acp/auth-login-binding', () => ({
  AcpAuthLoginBinding: { create: async () => ({
    status: { follow: fixture.follow }, resize: vi.fn(), markUrlHandled: vi.fn(), dispose: fixture.stopped,
  }) },
}));
vi.mock('@renderer/lib/open-web-link', () => ({
  copyExternalLink: async () => true,
  openExternalLinkInBrowser: (url: string, onError?: (error: Error) => void) => {
    fixture.open(url);
    onError?.(new Error('Synthetic system browser refusal'));
  },
}));
vi.mock('@renderer/lib/stores/use-agents', () => ({ useAgent: () => ({ state: 'value', value: null, stale: false, error: null }) }));
vi.mock('@/components/settings/addServer/CommandBlock', () => ({ CommandBlock: () => null }));
vi.mock('@/i18n/registerSettingsCatalog', () => ({}));
vi.mock('@renderer/localization/use-session-messages', () => ({ useSessionMessages: () => ({
  translate: (key: string, values?: Record<string, string>) => {
    const dictionary = zhCNCapabilityMessages as Record<string,string>
    return Object.entries(values ?? {}).reduce((text, [name,value]) => text.replace('{'+name+'}',value), dictionary[key] ?? (key==='common.close'?'关闭':key))
  },
}) }));

const link = 'https://sign-in.invalid/authorize';
let clean = () => {};
afterEach(() => { clean(); fixture.follow.mockReset(); fixture.open.mockReset(); fixture.stopped.mockReset(); });
const cells = [
  ['light', 'terminal'], ['dark', 'terminal'],
  ['light', 'acp'], ['dark', 'acp'],
  ['light', 'codex'], ['dark', 'codex'],
] as const

it.each(cells)('keeps auth recovery in the dialog: %s %s', async (theme, kind) => {
  await page.viewport(940,580);
  document.documentElement.dataset.theme = theme;
  const host = document.body.appendChild(document.createElement('div'));
  host.style.cssText='position:fixed;inset:0;background:var(--bg)';
  const root = createRoot(host);
  clean=()=>{ root.unmount(); host.remove(); delete document.documentElement.dataset.theme; };
  fixture.follow.mockImplementation((listen: (state: AuthStatusModelState) => void) => {
    listen({status:{kind:'unauthenticated'},login:{
      methodId:'login',startedAt:1,transport:kind==='terminal'?'terminal':'acp-authenticate',
      pendingUrl: kind==='codex'?null:{id:'fixture',url:link},exit:null,
      ...(kind==='codex'?{outcome:{kind:'failed' as const,message:'宿主未收到授权回执。请重试。'}}:{}),
    }});
    return () => {};
  });
  const name = kind==='terminal'?'Claude Code':kind==='acp'?'CodeBuddy':'Codex';
  root.render(<Dialog open><DialogContent><AgentSignInModal
    providerId={kind==='terminal'?'claude':kind==='acp'?'codebuddy':'codex'} providerName={name}
    connectionId={kind==='codex'?'native':undefined}
    step={{methodId:'login',transport:kind==='acp'?'acp-authenticate':'terminal'}}
    onClose={()=>{}} onSuccess={()=>{}} /></DialogContent></Dialog>);
  if (kind!=='codex') {
    await page.getByRole('button',{name:'打开授权页'}).click();
    expect(fixture.open).toHaveBeenCalledExactlyOnceWith(link);
    await expect.element(page.getByTestId('agent-sign-in-copy-link')).toBeVisible();
  } else await expect.element(page.getByTestId('agent-sign-in-failed')).toBeVisible();
  await page.screenshot({path:'__screenshots__/q403-'+theme+'-'+kind+'.png'});
  expect(document.querySelector('[role=dialog] [role=alert]')?.textContent).toBe(kind==='codex'?'宿主未收到授权回执。请重试。':'浏览器没打开。可以复制链接。');
});
