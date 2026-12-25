import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSandboxPlan } from '@gugu/session-core/agents/agent-run-context'
import { loadSessionAcpCapabilities, PRODUCT_CAPABILITY_PACKAGES } from '../../../../apps/desktop/electron/capability-bundle'
import { admitSandboxedTool } from '../../../../apps/desktop/electron/permissions/sandboxed-tools'
import { endSessionSandbox, handFileToSession, recordSessionSandbox, sessionLaunchSandboxed, sessionSandbox } from '../../../../apps/desktop/electron/foundation/session-sandbox'

/** Runs once, right after the next path was looked up and found allowed: what the agent does in that moment. */
const race = vi.hoisted(() => ({ now: undefined as (() => Promise<void>) | undefined }))
vi.mock('@gugu/core/local/state/agentFileBoundary', async (original) => {
  const actual = await original<typeof import('@gugu/core/local/state/agentFileBoundary')>()
  return { ...actual, requireAgentFileAccess: async (file: string) => {
    const found = await actual.requireAgentFileAccess(file)
    if (race.now && found.includes('/project/')) { const act = race.now; race.now = undefined; await act() }
    return found
  } }
})

const REFUSED = '这个智能体开着沙盒，不能用这个工具'
let root: string
let plan: AgentSandboxPlan

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'session-sandbox-test-')))
  const project = join(root, 'project'), config = join(root, 'config')
  await mkdir(project)
  await mkdir(config)
  await writeFile(join(project, 'a.txt'), 'a')
  await writeFile(join(config, 'auth.json'), '{}')
  await writeFile(join(root, 'secret.txt'), 's')
  await symlink(join(root, 'secret.txt'), join(project, 'link.txt'))
  plan = { write: [project, config], read: [], keep: [], hide: [join(config, 'auth.json')], loopback: [], tmp: config, handed: join(root, 'handed'), tmpEnv: [] }
  await mkdir(plan.handed)
  plan.read.push(plan.handed)
})
afterEach(() => rm(root, { recursive: true, force: true }))

describe('admitSandboxedTool', () => {
  it('leaves a session outside the sandbox alone', async () => {
    await admitSandboxedTool(undefined, 'js', { code: '1' })
    await admitSandboxedTool(undefined, 'message_send', { file_path: join(root, 'secret.txt') })
  })

  it.each(['js', 'session_open_in_tab', 'password_run', 'app_create', 'app_pack', 'app_install', 'app_manage', 'device_call', 'html_preview', 'office__open',
    'message_send_as_owner', 'contact_friend', 'message_invite', 'group_add_agent', 'group_set_role', 'group_webhook', 'group_folder_add', 'expert_save', 'password_fill',
    'group_announcement_post', 'topic_delete', 'session_search', 'session_set_parent', 'session_stop',
    'password_credentials', 'owner_friends_list', 'group_avatar_set', 'group_leave', 'activity_list', 'activity_context',
    'group_bot', 'group_create', 'group_update', 'group_join_decide', 'group_remove_member', 'group_folder_remove', 'topic_invite',
    'group_announcement_update', 'group_announcement_delete', 'session_archive', 'password_save', 'js_reset',
    'a_tool_nobody_reviewed', 'constructor'])(
    'refuses %s, called by name or through catalog_call', async (tool) => {
      await expect(admitSandboxedTool(plan, tool, {})).rejects.toThrow(REFUSED)
      await expect(admitSandboxedTool(plan, 'catalog_call', { tool: ` ${tool} `, args: {} })).rejects.toThrow(REFUSED)
    })

  it.each(['message_history', 'session_message', 'session_spawn', 'schedule_create', 'web_search', 'generate_image', 'topic_open'])('lets %s through', async (tool) => {
    await admitSandboxedTool(plan, tool, {})
    await admitSandboxedTool(plan, 'catalog_call', { tool, args: {} })
  })

  it.each([['session_get', 'session_id', {}], ['session_children', 'session_id', {}],
    ['schedule_list', 'session_id', {}], ['schedule_cancel', 'session_id', { schedule_id: 'schedule:a' }]])(
    'lets %s through, but not with %s', async (tool, name, args) => {
      await admitSandboxedTool(plan, tool, args)
      await expect(admitSandboxedTool(plan, tool, { ...args, [name]: 'x' })).rejects.toThrow(`不能带 ${name}`)
      await expect(admitSandboxedTool(plan, 'catalog_call', { tool, args: JSON.stringify({ ...args, [name]: 'x' }) })).rejects.toThrow(`不能带 ${name}`)
    })

  it('reads arguments that come as JSON text', async () => {
    const outside = { file_path: join(root, 'secret.txt') }
    await expect(admitSandboxedTool(plan, 'catalog_call', { tool: 'file_put', args: JSON.stringify(outside) })).rejects.toThrow('只能用项目文件夹')
    await expect(admitSandboxedTool(plan, 'message_send', { files: JSON.stringify([outside]) })).rejects.toThrow('只能用项目文件夹')
    await admitSandboxedTool(plan, 'message_send', { text: '{ not json' })
  })

  it('lets Gugu send project files and plain words', async () => {
    await admitSandboxedTool(plan, 'message_send', { text: '/etc is a folder', file_path: join(root, 'project/a.txt') })
    await admitSandboxedTool(plan, 'message_send', { files: [{ file_path: 'a.txt' }] })
    await admitSandboxedTool(plan, 'message_send', { text: '../ and ~ are only words' })
  })

  it.each([
    ['a file outside', () => ({ file_path: join(root, 'secret.txt') })],
    ['the same with spaces around it', () => ({ file_path: `  ${join(root, 'secret.txt')} ` })],
    ['a link in the project that leads outside', () => ({ file_path: 'link.txt' })],
    ['a way out by ..', () => ({ file_path: '../secret.txt' })],
    ['a home path', () => ({ cwd: '~/.ssh' })],
    ['the sign-in file', () => ({ file_path: join(root, 'config/auth.json') })],
    ['a path in a field with another name', () => ({ source: join(root, 'secret.txt') })],
    ['a path inside a list', () => ({ files: [{ file_path: join(root, 'secret.txt') }] })],
  ])('refuses %s', async (_name, args) => {
    await expect(admitSandboxedTool(plan, 'message_send', args())).rejects.toThrow('这个智能体开着沙盒')
    await expect(admitSandboxedTool(plan, 'catalog_call', { tool: 'file_put', args: args() })).rejects.toThrow('这个智能体开着沙盒')
  })
})

describe('the file a tool reads', () => {
  /** The one path in the call as its tool gets it. */
  const given = (call: { args: unknown }) => /\/[^"\\]+/.exec(JSON.stringify(call.args))![0]
  const linkOver = async (target: string) => {
    await symlink(target, join(root, 'swap'))
    await rename(join(root, 'swap'), join(plan.write[0]!, 'a.txt'))
  }

  it.each([
    ['file_path', { file_path: 'a.txt' }],
    ['one of files', { files: [{ file_path: 'a.txt' }], text: 'hi' }],
    ['files as JSON text', { files: JSON.stringify([{ file_path: 'a.txt' }]) }],
    ['image_path', { image_path: 'a.txt' }],
    ['avatar_path', { avatar_path: 'a.txt' }],
  ])('is a copy of the one that was checked, under its own name (%s)', async (_name, args) => {
    const call = await admitSandboxedTool(plan, 'catalog_call', { tool: 'message_send', args })
    const copy = given(call)
    expect(copy.startsWith(`${plan.handed}/`) && copy.endsWith('/a.txt')).toBe(true)
    // Whatever the project's file becomes, the tool has the checked one.
    await linkOver(join(root, 'secret.txt'))
    expect(await readFile(copy, 'utf8')).toBe('a')
    await call.release!()
    expect(await readdir(plan.handed)).toEqual([])
  })

  it('follows a link that stays in the project', async () => {
    await symlink('a.txt', join(plan.write[0]!, 'same.txt'))
    const copy = given(await admitSandboxedTool(plan, 'file_put', { file_path: 'same.txt' }))
    expect(copy).toMatch(/\/same\.txt$/)
    expect(await readFile(copy, 'utf8')).toBe('a')
  })

  it.each([['a file outside', () => join(root, 'secret.txt')], ['the sign-in file', () => join(root, 'config/auth.json')]])(
    'is refused when a link to %s takes its place between the check and the read', async (_what, target) => {
      race.now = () => linkOver(target())
      await expect(admitSandboxedTool(plan, 'file_put', { file_path: 'a.txt' })).rejects.toThrow()
      expect(race.now).toBeUndefined()
      expect(await readdir(plan.handed)).toEqual([])
    })

  it('is refused when its folder is swapped for a link outside in that moment', async () => {
    const [inside, outside] = [join(plan.write[0]!, 'd'), join(root, 'outside')]
    for (const folder of [inside, outside]) { await mkdir(folder); await writeFile(join(folder, 'f'), folder) }
    race.now = async () => { await rename(inside, join(root, 'moved')); await symlink(outside, inside) }
    await expect(admitSandboxedTool(plan, 'file_put', { file_path: 'd/f' })).rejects.toThrow()
    expect(await readdir(plan.handed)).toEqual([])
  })

  it('is an ordinary file: a pipe neither waits nor passes', async () => {
    execFileSync('mkfifo', [join(plan.write[0]!, 'pipe')])
    await expect(admitSandboxedTool(plan, 'file_put', { file_path: 'pipe' })).rejects.toThrow('只能用普通文件')
    await expect(admitSandboxedTool(plan, 'file_put', { file_path: '.' })).rejects.toThrow('只能用普通文件')
  })

  it('leaves everything else in the call as it was', async () => {
    const args = { text: '{ "a":  1 }', n: 1, on: true, none: null, list: ['x'] }
    expect((await admitSandboxedTool(plan, 'message_send', args)).args).toEqual(args)
    expect((await admitSandboxedTool(undefined, 'message_send', args)).args).toBe(args)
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
  expect(boxed).toContain('npm install')
  expect(boxed.replace(/<gugu_sandbox>.*?<\/gugu_sandbox>\\+n/g, '')).toBe(open)
})
