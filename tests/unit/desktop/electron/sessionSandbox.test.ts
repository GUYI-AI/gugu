import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentSandboxPlan } from '@gugu/session-core/agents/agent-run-context'
import { loadSessionAcpCapabilities, PRODUCT_CAPABILITY_PACKAGES } from '../../../../apps/desktop/electron/capability-bundle'
import { CORE_TOOL_RISKS } from '../../../../apps/desktop/electron/permissions/inventory'
import { admitSandboxedTool } from '../../../../apps/desktop/electron/permissions/sandboxed-tools'
import { endSessionSandbox, handFileToSession, recordSessionSandbox, sessionLaunchSandboxed, sessionSandbox } from '../../../../apps/desktop/electron/foundation/session-sandbox'

let root: string
let plan: AgentSandboxPlan

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'session-sandbox-test-')))
  const project = join(root, 'project'), config = join(root, 'config')
  await mkdir(project)
  await mkdir(config)
  await writeFile(join(project, 'a.txt'), 'a')
  await mkdir(join(root, 'shared'))
  await writeFile(join(root, 'shared/auth.json'), '{}')
  await writeFile(join(root, 'secret.txt'), 's')
  await symlink(join(root, 'secret.txt'), join(project, 'link.txt'))
  plan = { write: [project, config], read: [], keep: [], hide: [join(root, 'shared')], loopback: [], tmp: config, handed: join(root, 'handed'), roots: join(root, 'handed/roots.pem'), tmpEnv: [], failed: { missing: '', ubuntu: '', denied: '', linkedFolder: '' } }
  await mkdir(plan.handed)
  plan.read.push(plan.handed)
})
afterEach(() => rm(root, { recursive: true, force: true }))

describe('admitSandboxedTool', () => {
  it('leaves a session outside the sandbox alone', async () => {
    await admitSandboxedTool(undefined, 'js', { code: '1' })
    await admitSandboxedTool(undefined, 'message_send', { file_path: join(root, 'secret.txt') })
  })

  it.each(['js', 'js_reset', 'device_call', 'app_create', 'app_pack', 'app_install', 'app_manage', 'password_run', 'password_fill', 'password_credentials',
    'password_save', 'activity_context', 'session_search', 'office__open', 'connected__send'])(
    'refuses %s, called by name or through catalog_call, and says why and what to do', async (tool) => {
      const said = new RegExp(`^这个智能体开着沙盒，不能用 ${tool}：.{4,}请.{4,}。$`)
      await expect(admitSandboxedTool(plan, tool, {})).rejects.toThrow(said)
      await expect(admitSandboxedTool(plan, 'catalog_call', { tool: ` ${tool} `, args: {} })).rejects.toThrow(said)
    })

  it('lets every other tool of Gugu through', async () => {
    const open: string[] = []
    for (const tool of Object.keys(CORE_TOOL_RISKS)) await admitSandboxedTool(plan, tool, {}).then(() => open.push(tool), () => {})
    expect(Object.keys(CORE_TOOL_RISKS).length - open.length).toBe(13)
    expect(open).toEqual(expect.arrayContaining(['message_send', 'session_spawn', 'session_open_in_tab', 'group_folder_add', 'expert_save', 'group_webhook']))
  })

  it.each([
    ['a file of the project', { text: '/etc is a folder', file_path: 'a.txt' }],
    ['the same by its whole path', () => ({ files: [{ file_path: join(root, 'project/a.txt') }] })],
    ['one Gugu gave it', () => ({ file_path: join(plan.handed, 'x') })],
    ['words that look like paths', { text: '../ and ~ and {"file_path":"/etc/passwd"}' }],
  ])('lets a tool have %s', async (_what, args) => {
    const given = typeof args === 'function' ? args() : args
    await admitSandboxedTool(plan, 'message_send', given)
    await admitSandboxedTool(plan, 'catalog_call', { tool: 'message_send', args: JSON.stringify(given) })
  })

  it.each([
    ['a file outside', () => ({ file_path: join(root, 'secret.txt') })],
    ['the same with spaces around it', () => ({ file_path: `  ${join(root, 'secret.txt')} ` })],
    ['a link in the project that leads outside', () => ({ file_path: 'link.txt' })],
    ['a way out by ..', () => ({ file_path: '../secret.txt' })],
    ['a home path', () => ({ cwd: '~/.ssh' })],
    ['the sign-in file', () => ({ file_path: join(root, 'shared/auth.json') })],
    ['a path inside a list', () => ({ files: [{ file_path: join(root, 'secret.txt') }] })],
    ['a list as JSON text', () => ({ files: JSON.stringify([{ file_path: join(root, 'secret.txt') }]) })],
  ])('refuses %s', async (_name, args) => {
    await expect(admitSandboxedTool(plan, 'message_send', args())).rejects.toThrow('这个智能体开着沙盒')
    await expect(admitSandboxedTool(plan, 'catalog_call', { tool: 'file_put', args: args() })).rejects.toThrow('这个智能体开着沙盒')
    await expect(admitSandboxedTool(plan, 'catalog_call', { tool: 'file_put', args: JSON.stringify(args()) })).rejects.toThrow('这个智能体开着沙盒')
  })
})

it('answers for how the engine was last started', () => {
  recordSessionSandbox('session-1', plan, {})
  expect(sessionSandbox('session-1')).toBe(plan)
  recordSessionSandbox('session-1', 'open', {})
  expect(sessionSandbox('session-1')).toBeUndefined()
})

it('lets a session call no tool between getting them back and its engine starting', async () => {
  recordSessionSandbox('session-2', 'starting', {})
  await expect(admitSandboxedTool(sessionSandbox('session-2'), 'message_send', {})).rejects.toThrow('还没启动好')
  await expect(handFileToSession('session-2', join(root, 'secret.txt'))).rejects.toThrow('还没启动好')
  recordSessionSandbox('session-2', 'open', {})
})

it('hands a sandboxed session a copy of the one file, and any other session the file itself', async () => {
  const file = join(root, 'secret.txt')
  expect(await handFileToSession('session-3', file)).toBe(file)
  recordSessionSandbox('session-3', plan, {})
  const copy = await handFileToSession('session-3', file)
  expect(copy.startsWith(`${plan.handed}/`) && copy.endsWith('/secret.txt')).toBe(true)
  expect(await readFile(copy, 'utf8')).toBe('s')
  await admitSandboxedTool(plan, 'message_send', { file_path: copy })
  recordSessionSandbox('session-3', 'open', {})
})

describe('sessionLaunchSandboxed', () => {
  it('answers only for a launch that has got as far as knowing', () => {
    const first = {}, second = {}
    expect(sessionLaunchSandboxed('r')).toBeNull()
    recordSessionSandbox('r', 'starting', first)
    expect(sessionLaunchSandboxed('r')).toBeNull()
    recordSessionSandbox('r', plan, first)
    expect(sessionLaunchSandboxed('r')).toBe(true)
    endSessionSandbox('r', first)
    expect(sessionLaunchSandboxed('r')).toBeNull()
    recordSessionSandbox('r', 'open', second)
    expect(sessionLaunchSandboxed('r')).toBe(false)
    // The older launch ending late says nothing about this one.
    endSessionSandbox('r', first)
    expect(sessionLaunchSandboxed('r')).toBe(false)
    endSessionSandbox('r', second)
    expect(sessionLaunchSandboxed('r')).toBeNull()
  })

  it('a sandboxed session that ended keeps its tools shut', async () => {
    const launch = {}
    recordSessionSandbox('ended', plan, launch)
    endSessionSandbox('ended', launch)
    await expect(admitSandboxedTool(sessionSandbox('ended'), 'message_send', {})).rejects.toThrow('还没启动好')
  })
})

it.each(['claude', 'codex'])('tells a sandboxed %s what fails there, and changes nothing it tells any other session', (provider) => {
  const bundle = {
    sessionKey: `told-${provider}`, mcpServers: [], mcpDisabled: undefined, env: { GUGU_HOME: root }, model: null, autonomy: null,
    promptBlocks: { platform: 'Platform.' }, packages: PRODUCT_CAPABILITY_PACKAGES, appSkills: [], appServerOrigins: [], apps: [],
  }
  const said = () => JSON.stringify(loadSessionAcpCapabilities(provider, bundle, { cwd: root, lifecycle: 'fresh', harnessVersion: null }))
  const open = said()
  expect(open).not.toMatch(/sandbox>/)
  recordSessionSandbox(bundle.sessionKey, 'starting', {})
  const boxed = said()
  expect(boxed).toContain('git push')
  expect(boxed.replace(/<gugu_sandbox>.*?<\/gugu_sandbox>\\+n/g, '')).toBe(open)
})
