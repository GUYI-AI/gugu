import { egress } from '@gugu/core/shared/egress'
import { resetInstallationCapabilitiesForTest } from '@gugu/core/cloud/optionalServices'
import type { Session } from '@supabase/supabase-js'
import { createRoot } from 'react-dom/client'
import { createInstance } from 'i18next'
import { I18nextProvider } from 'react-i18next'
import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { ShellErrorBoundary } from '@/components/ShellErrorBoundary'
import { publishRendererSession } from '@/lib/sessionPublication'
import { appVersion } from '@/lib/appVersion'
import { installErrorRingBuffer } from '@/lib/diagnostics/errorRingBuffer'
import en from '@/i18n/locales/en-US/main'
import zh from '@/i18n/locales/zh-CN/main'
import enCommon from '@/i18n/locales/en-US/common'
import zhCommon from '@/i18n/locales/zh-CN/common'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/styles/tokens.css'
import '@renderer/index.css'

const fixture = vi.hoisted(() => ({
  platform: 'web',
  send: vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(null, { status: 201 })),
}))
vi.mock('@capacitor/core', async (original) => {
  const actual = await original<typeof import('@capacitor/core')>()
  return { ...actual, Capacitor: {
    ...actual.Capacitor,
    getPlatform: () => fixture.platform,
    isNativePlatform: () => fixture.platform !== 'web',
  } }
})

// The app installs this from main.tsx; the report's earlier errors come from it.
installErrorRingBuffer()
const unsafe = 'PRIVATE-CHAT fixture@example.invalid /Users/fixture/notes.md token=ggwh_fake-only'
const networkFailure = 'Failed to fetch'
const feedbackOwnerId = '10000000-0000-4000-8000-000000000001'
function RenderFailure({ message }: { message: string }): never { throw new Error(message) }
let clean=()=>{}
afterEach(() => {
  clean()
  publishRendererSession('SIGNED_OUT', null)
  delete document.documentElement.dataset.theme
  vi.restoreAllMocks()
  fixture.send.mockReset()
})

async function mount(language: string, theme: string, platform: string, signedIn = true, message = unsafe, feedback = true) {
  // Browser setup already imports egress. Spy on that instance and reserve the one-shot failure for the POST.
  vi.spyOn(egress, 'fetch').mockImplementation((input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname
    if (path === '/rest/v1/rpc/capabilities') return Promise.resolve(Response.json({ release: 'test', capabilities: feedback ? ['feedback'] : [] }))
    if (path !== '/rest/v1/feedback') throw new Error('Unexpected feedback test request')
    return fixture.send(input, init)
  })
  resetInstallationCapabilitiesForTest({ release: 'test', capabilities: new Set(feedback ? ['feedback'] : []) })
  await page.viewport(390,844)
  const i18n=createInstance()
  await i18n.init({ lng:language, defaultNS:'main', resources:{'en-US':{main:en,common:enCommon},'zh-CN':{main:zh,common:zhCommon}}, interpolation:{escapeValue:false} })
  document.documentElement.dataset.theme=theme
  fixture.platform=platform
  if (signedIn) publishRendererSession('SIGNED_IN', { user: { id: feedbackOwnerId }, access_token: 'synthetic-feedback-fixture' } as Session)
  vi.spyOn(appVersion, 'fetch').mockResolvedValue('0.3.23')
  const panel=document.body.appendChild(document.createElement('div'))
  panel.style.cssText='position:fixed;inset:0;display:flex;background:var(--bg)'
  const root=createRoot(panel); clean=()=>{root.unmount();panel.remove()}
  root.render(<I18nextProvider i18n={i18n}><ShellErrorBoundary feedbackUserId={signedIn ? feedbackOwnerId : undefined}><div><RenderFailure message={message} /></div></ShellErrorBoundary></I18nextProvider>)
  await until('real shell boundary renders',()=>!!document.querySelector('[data-testid="shell-error-fallback"]'))
}

it.each([['zh-CN','light','android'],['zh-CN','dark','android'],['en-US','light','ios'],['en-US','dark','ios'],['en-US','light','web']] as const)('sends from the shell via real feedback HTTP contract only when tapped: %s %s %s', async (language,theme,os)=>{
  fixture.send.mockRejectedValueOnce(new TypeError(networkFailure))
  fixture.send.mockResolvedValue(new Response(null,{status:201}))
  await mount(language,theme,os,true,unsafe)
  const label=language==='zh-CN'?'发送错误报告':'Send error report'
  const action=page.getByRole('button',{name:label,exact:true})
  expect(fixture.send).not.toHaveBeenCalled()
  expect([...document.querySelectorAll('[data-testid="shell-error-fallback"] button')].map(button=>button.textContent)).toContain(label)
  await expect.element(action).toBeVisible()
  await page.screenshot({path:'__screenshots__/q439-'+language+'-'+theme+'-ready.png'})
  await action.click()
  const failure = (language === 'zh-CN' ? zh : en).errorBoundary.shell.feedbackOffline
  await expect.element(page.getByText(failure, { exact: true })).toBeVisible()
  expect(document.querySelector('[data-testid="shell-error-fallback"] [role="status"]')?.textContent).not.toMatch(/TypeError|Failed to fetch|PRIVATE-CHAT/)
  expect(fixture.send).toHaveBeenCalledTimes(1)
  await page.screenshot({path:'__screenshots__/q439-'+language+'-'+theme+'-failed.png'})
  await action.click()
  await expect.element(page.getByRole('button',{name:language==='zh-CN'?'已发送':'Sent',exact:true})).toBeDisabled()
  expect(fixture.send).toHaveBeenCalledTimes(2)
  const [url,init]=fixture.send.mock.calls[1]!
  expect(new URL(typeof url==='string'?url:'url' in url?url.url:url.href).pathname).toBe('/rest/v1/feedback')
  expect(init?.method).toBe('POST')
  const headers=new Headers(init?.headers)
  expect(headers.get('content-profile')).toBe('identity')
  expect(headers.get('authorization')).toBe('Bearer synthetic-feedback-fixture')
  const body=JSON.parse(String(init?.body))
  expect(body).toEqual({user_id:feedbackOwnerId, content:expect.any(String), module:'app', screenshot_paths:[], app_version:'0.3.23', platform:expect.any(String), diagnostics:expect.any(Object)})
  // The whole report goes: the error as thrown and every component, lowercase ones included. Only keys and tokens go out.
  expect(body.content).toContain('PRIVATE-CHAT fixture@example.invalid /Users/fixture/notes.md')
  expect(body.content).toContain('RenderFailure')
  expect(JSON.stringify(body)).not.toContain('ggwh_fake')
  const report=body.diagnostics.crash
  expect(report.boundary).toBe('shell')
  expect(report.error.stack.join('\n')).toContain('RenderFailure')
  expect(report.component_stack.join('\n')).toMatch(/\bdiv\b/)
  expect(report.app.version).toBe('0.3.23')
  expect(body.diagnostics.recent_errors.length).toBeGreaterThan(0)
  await page.screenshot({path:'__screenshots__/q439-'+language+'-'+theme+'-sent.png'})
})

it.each([['web',false],['android',false]] as const)('hides the action when signed out: %s %s', async (os,signedIn)=>{
  await mount('en-US','light',os,signedIn)
  await expect.element(page.getByRole('button',{name:'Send error report',exact:true})).not.toBeInTheDocument()
  expect(fixture.send).not.toHaveBeenCalled()
})

it('hides the action on an authenticated phone when feedback is absent', async () => {
  await mount('en-US', 'light', 'ios', true, unsafe, false)
  await expect.element(page.getByRole('button', { name: 'Send error report', exact: true })).not.toBeInTheDocument()
  expect(fixture.send).not.toHaveBeenCalled()
})

it('keeps a backend refusal generic and the action retryable', async () => {
  fixture.send.mockResolvedValueOnce(new Response(JSON.stringify({code:'P0001',message:unsafe}), {status:503,headers:{'Content-Type':'application/json'}}))
  await mount('en-US', 'light', 'ios')
  const action = page.getByRole('button', { name: 'Send error report', exact: true })
  await action.click()
  await expect.element(page.getByText(en.errorBoundary.shell.feedbackFailed, { exact: false })).toBeVisible()
  await expect.element(action).toBeEnabled()
  expect(document.querySelector('[role="status"]')?.textContent).not.toContain(unsafe)
})
