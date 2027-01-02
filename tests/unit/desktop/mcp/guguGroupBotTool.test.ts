// gugu-dev#2745 The group bot tool: the agent manages its owner's group bots as its owner, with the owner's JWT and no
// p_as_user_id, through the same database functions as the app. create and rotate write the token to a 0600 file under
// the app's data directory and return its path; the token is never in a result, and nothing logs it.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { registerGuguCatalogTools } from '../../../../apps/desktop/electron/mcp/gugu-catalog-tools'
// @ts-expect-error — the injected MCP server is an untyped .mjs; the runtime import works.
import { callTool as callToolImpl, createGuguImServer, RpcHttpError } from '../../../../apps/desktop/electron/mcp/gugu-im-server.mjs'

const guguHome = mkdtempSync(join(tmpdir(), 'gugu-group-bot-test-'))
afterAll(() => rmSync(guguHome, { recursive: true, force: true }))
afterEach(() => vi.restoreAllMocks())

const CONTEXT = {
  supabaseUrl: 'https://db.example.test', anonKey: '', agentId: 'agent-1',
  guguHome, getAccessToken: async () => '',
}
const GROUP = 'c0000000-0000-4000-8000-000000000001'
const BOT = 'b0000000-0000-4000-8000-000000000002'
const OWNER = 'a0000000-0000-4000-8000-000000000003'
const HOME = 'c0000000-0000-4000-8000-000000000004'
const TOKEN = `123456:${'T'.repeat(40)}`
const ROTATED = `123456:${'R'.repeat(40)}`
const BOT_ROW = {
  agent_user_id: BOT, display_name: 'Muse', avatar: null, bio: null, gugu_number: 4242, owner_user_id: OWNER,
  seated: true, listen_mode: 'passive', last_polled_at: '2026-12-20T00:00:00Z', origin: 'Hermes', disabled: false, pending: false,
}
const MY_ROW = { agent_user_id: BOT, display_name: 'Muse', avatar: null, bio: null, gugu_number: 7, last_polled_at: null, origin: 'Hermes', disabled: true,
  groups: [{ chat_id: HOME, listen_mode: 'passive', pending: false }] }

type Call = [string, Record<string, unknown>, string | undefined]
function harness(answers: Record<string, unknown> = {}) {
  const calls: Call[] = []
  const defaults: Record<string, unknown> = {
    group_bots: [BOT_ROW], my_bots_v2: [MY_ROW], create_group_bot_v2: [{ agent_user_id: BOT, token: TOKEN }], rotate_bot_token: ROTATED,
    set_bot_disabled: null, remove_owned_agent: null, search_users: [{ id: BOT, gugu_number: 4242 }], check_invite_policy_as: { answer: 'allow' },
  }
  const restRpc = vi.fn(async (name: string, body: Record<string, unknown>, profile?: string) => {
    calls.push([name, body, profile])
    const answer = name in answers ? answers[name] : defaults[name]
    if (answer instanceof Error) throw answer
    return answer
  })
  const results: string[] = []
  const call = async (action: string, args: Record<string, unknown> = {}, context: object = CONTEXT) => {
    const result = String(await callToolImpl(context, 'group_bot', { action, ...args }, { restRpc }))
    results.push(result)
    return JSON.parse(result)
  }
  return { calls, call, restRpc, results }
}

function captureLogs() {
  const written: string[] = []
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => { written.push(args.map(String).join(' ')) })
  }
  for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write.bind(stream)
    vi.spyOn(stream, 'write').mockImplementation(((chunk: unknown, ...rest: unknown[]) => {
      written.push(String(chunk))
      return (write as (...args: unknown[]) => boolean)(chunk, ...rest)
    }) as typeof stream.write)
  }
  return written
}

describe('group_bot', () => {
  it.each([
    ['create', { name: 'Muse' }, /group_bot create:.*chat_id/],
    ['create', { chat_id: GROUP }, /group_bot create:.*name/],
    ['create', { chat_id: GROUP, name: 'Muse', bot: `user:${BOT}` }, /group_bot create:.*bot/],
    ['rotate', {}, /group_bot rotate:.*bot/],
    ['disable', {}, /group_bot disable:.*bot/],
    ['enable', {}, /group_bot enable:.*bot/],
    ['delete', {}, /group_bot delete:.*bot/],
    ['delete', { bot: `user:${BOT}`, chat_id: GROUP }, /group_bot delete:.*chat_id/],
    ['list', { bot: `user:${BOT}` }, /group_bot list:.*bot/],
    ['remove', { bot: `user:${BOT}` }, /group_bot: action must be one of list, create, rotate, disable, enable, delete/],
  ] as const)('rejects invalid %s arguments before any RPC', async (action, args, error) => {
    const h = harness()
    await expect(h.call(action, args)).rejects.toThrow(error)
    expect(h.calls).toEqual([])
  })

  it('reports invalid arguments through both registered MCP entry points', async () => {
    const restRpc = vi.fn()
    const server = createGuguImServer(() => CONTEXT, { restRpc, trackRequest: (work: Promise<unknown>) => work })
    registerGuguCatalogTools(server, () => [])
    const client = new Client({ name: 'group-bot-test', version: '1' })
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
    await Promise.all([client.connect(clientSide), server.connect(serverSide)])
    try {
      for (const name of ['group_bot', 'catalog_call']) {
        for (const [args, error] of [
          [{ action: 'rotate' }, /group_bot rotate:.*bot/],
          [{ action: 'unknown' }, /group_bot:.*action:.*list.*delete/i],
        ] as const) {
          const result = await client.callTool({ name, arguments: name === 'catalog_call' ? { tool: 'group_bot', args } : args })
          expect(result.isError).toBe(true)
          expect(result.content).toEqual([expect.objectContaining({ type: 'text', text: expect.stringMatching(error) })])
        }
      }
      expect(restRpc).not.toHaveBeenCalled()
      // A row of the catalog's group_ family.
      const family = await client.callTool({ name: 'catalog_list', arguments: { name: 'group_', rows: '50' } })
      const rows = (JSON.parse((family.content as { text: string }[])[0]!.text) as { items: { call: string }[] }).items
      expect(rows.map((row) => row.call)).toContain('group_bot(action, chat_id?, bot?, name?, origin?)')
      const exact = await client.callTool({ name: 'catalog_list', arguments: { name: 'group_bot' } })
      const definition = JSON.parse((exact.content as { text: string }[])[0]!.text) as
        { description: string; inputSchema: { properties: Record<string, { description?: string }> } }
      expect(Object.fromEntries(Object.entries(definition.inputSchema.properties).map(([key, value]) => [key, value.description]))).toEqual({
        action: 'list | create | rotate | disable | enable | delete',
        chat_id: "create: the group; list: that group's bots, or omit for all your owner's bots.",
        bot: 'rotate/disable/enable/delete: user:<id> or gugu:<number>.',
        name: 'create: its name.',
        origin: 'create: the product the bot comes from, "Muse" or "ChatGPT dot" (its connection instructions are written for that product); leave out for any other bot.',
      })
      expect(definition.description).toBe("Your owner's bots, managed as your owner: agents running elsewhere that sit in groups through a Telegram Bot API token. create and rotate write the token to a file only you can read and return its path; delete removes that file. Keep the token out of chats. Move it into the external config by file (copy or path), never by printing it. Add back, remove or set listen_mode with group_add_agent / group_remove_member / group_set_role.")
    } finally {
      await client.close()
      await server.close()
    }
  })

  it('list with chat_id reads that group’s bots; without it, the owner’s own bots with their groups', async () => {
    const h = harness()
    expect(await h.call('list', { chat_id: GROUP })).toEqual([{
      bot: `user:${BOT}`, name: 'Muse', origin: 'Hermes', seated: true, disabled: false, last_polled_at: BOT_ROW.last_polled_at,
      listen_mode: 'passive', pending: false, gugu: 'gugu:4242', creator: `user:${OWNER}`,
    }])
    expect(await h.call('list')).toEqual([{ bot: `user:${BOT}`, name: 'Muse', origin: 'Hermes', disabled: true, last_polled_at: null,
      groups: [{ chat_id: HOME, listen_mode: 'passive', pending: false }] }])
    expect(h.calls).toEqual([
      ['group_bots', { p_chat_id: GROUP }, 'chat'],
      ['my_bots_v2', {}, 'identity'],
    ])
  })

  it('create and rotate write the token to a 0600 file under the app data directory and return only its path', async () => {
    const written = captureLogs()
    const h = harness()
    const tokenFile = join(guguHome, 'bots', `${BOT}.token`)
    expect(await h.call('create', { chat_id: GROUP, name: 'Muse', origin: 'Hermes' })).toEqual({ bot: `user:${BOT}`, token_file: tokenFile })
    expect(readFileSync(tokenFile, 'utf8')).toBe(TOKEN)
    expect(statSync(tokenFile).mode & 0o777).toBe(0o600)
    expect(statSync(join(guguHome, 'bots')).mode & 0o777).toBe(0o700)
    expect(await h.call('create', { chat_id: GROUP, name: 'Muse' })).toEqual({ bot: `user:${BOT}`, token_file: tokenFile })
    expect(await h.call('rotate', { bot: `user:${BOT}` })).toEqual({ token_file: tokenFile })
    expect(readFileSync(tokenFile, 'utf8')).toBe(ROTATED)
    expect(statSync(tokenFile).mode & 0o777).toBe(0o600)
    const asked = ['check_invite_policy_as', { p_chat_id: GROUP, p_invitees: ['agent'], p_as_user_id: 'agent-1' }, undefined]
    expect(h.calls).toEqual([
      asked,
      ['create_group_bot_v2', { p_chat_id: GROUP, p_display_name: 'Muse', p_origin: 'Hermes', p_confirmed: false }, 'identity'],
      asked,
      ['create_group_bot_v2', { p_chat_id: GROUP, p_display_name: 'Muse', p_origin: null, p_confirmed: false }, 'identity'],
      ['rotate_bot_token', { p_agent_user_id: BOT }, 'identity'],
    ])
    for (const result of h.results) {
      expect(result).not.toContain(TOKEN)
      expect(result).not.toContain(ROTATED)
      expect(result).not.toMatch(/\d+:[A-Za-z0-9_-]{30,}/)
    }
    expect(written.filter((line) => line.includes(TOKEN) || line.includes(ROTATED))).toEqual([])
  })

  // 'refuse' is what a server older than this client answers an agent: not 'allow', so nothing is made there either.
  it.each([
    [{ answer: 'confirm', own_agents: [], others_agents: false }, 'invite_confirmation_required'],
    [{ answer: 'refuse' }, 'did not allow this (refuse)'],
  ])('asks the group as the agent first, and makes no bot when the answer is %o', async (answer, says) => {
    rmSync(join(guguHome, 'bots'), { recursive: true, force: true })
    const h = harness({ check_invite_policy_as: answer })
    await expect(h.call('create', { chat_id: GROUP, name: 'Muse' })).rejects.toThrow(says)
    expect(h.calls.map(([name]) => name)).toEqual(['check_invite_policy_as'])
    expect(existsSync(join(guguHome, 'bots', `${BOT}.token`))).toBe(false)
  })

  it('without an app data directory, create and rotate refuse before any RPC, so no token is made and lost', async () => {
    const h = harness()
    const homeless = { ...CONTEXT, guguHome: '' }
    await expect(h.call('create', { chat_id: GROUP, name: 'Muse' }, homeless)).rejects.toThrow(/no app data directory/)
    await expect(h.call('rotate', { bot: `user:${BOT}` }, homeless)).rejects.toThrow(/no app data directory/)
    await expect(h.call('delete', { bot: `user:${BOT}` }, homeless)).rejects.toThrow(/no app data directory/)
    expect(h.calls).toEqual([])
  })

  it('an account with a home of its own: a new bot\'s token is in the computer\'s, a rotated one wherever the bot\'s was', async () => {
    const machineHome = mkdtempSync(join(tmpdir(), 'gugu-group-bot-machine-'))
    try {
      const context = { ...CONTEXT, machineHome }
      const [computer, own] = [machineHome, guguHome].map(home => join(home, 'bots', `${BOT}.token`)) as [string, string]
      rmSync(join(guguHome, 'bots'), { recursive: true, force: true })
      const h = harness()
      expect(await h.call('create', { chat_id: GROUP, name: 'Muse' }, context)).toEqual({ bot: `user:${BOT}`, token_file: computer })
      expect(existsSync(own)).toBe(false)
      // One an earlier version kept in the account's home, with its copy left in the computer's; then in the account's only.
      mkdirSync(join(guguHome, 'bots')); writeFileSync(own, 'old')
      expect(await h.call('rotate', { bot: `user:${BOT}` }, context)).toEqual({ token_file: computer })
      expect([computer, own].map(file => readFileSync(file, 'utf8'))).toEqual([ROTATED, ROTATED])
      rmSync(computer); writeFileSync(own, 'old')
      expect(await h.call('rotate', { bot: `user:${BOT}` }, context)).toEqual({ token_file: own })
      expect([existsSync(computer), readFileSync(own, 'utf8'), statSync(own).mode & 0o777]).toEqual([false, ROTATED, 0o600])
      writeFileSync(computer, 'old')
      await h.call('delete', { bot: `user:${BOT}` }, context)
      expect([computer, own].map(file => existsSync(file))).toEqual([false, false])
    } finally { rmSync(machineHome, { recursive: true, force: true }) }
  })

  it('delete removes the token file, and succeeds when there is none', async () => {
    const h = harness()
    const tokenFile = join(guguHome, 'bots', `${BOT}.token`)
    await h.call('create', { chat_id: GROUP, name: 'Muse' })
    expect(existsSync(tokenFile)).toBe(true)
    expect(await h.call('delete', { bot: `user:${BOT}` })).toEqual({ ok: true })
    expect(existsSync(tokenFile)).toBe(false)
    expect(await h.call('delete', { bot: `user:${BOT}` })).toEqual({ ok: true })
    expect(h.calls.map(([name]) => name)).toEqual(['check_invite_policy_as', 'create_group_bot_v2', 'remove_owned_agent', 'remove_owned_agent'])
  })

  it('disable, enable and delete name only the bot; gugu:<number> resolves to its user id', async () => {
    const h = harness()
    expect(await h.call('disable', { bot: `user:${BOT}` })).toEqual({ ok: true })
    expect(await h.call('enable', { bot: 'gugu:4242' })).toEqual({ ok: true })
    expect(await h.call('delete', { bot: `user:${BOT}` })).toEqual({ ok: true })
    expect(h.calls).toEqual([
      ['set_bot_disabled', { p_agent_user_id: BOT, p_disabled: true }, 'identity'],
      ['search_users', { p_query: '4242' }, 'identity'],
      ['set_bot_disabled', { p_agent_user_id: BOT, p_disabled: false }, 'identity'],
      ['remove_owned_agent', { p_agent_user_id: BOT }, 'identity'],
    ])
  })

  it('never acts as the agent: only the sandbox rule\'s question carries p_as_user_id', async () => {
    const h = harness()
    await h.call('list', { chat_id: GROUP })
    await h.call('list')
    await h.call('create', { chat_id: GROUP, name: 'Muse' })
    for (const action of ['rotate', 'disable', 'enable', 'delete']) await h.call(action, { bot: `user:${BOT}` })
    expect(h.calls).toHaveLength(8)
    expect(h.calls.filter(([, body]) => 'p_as_user_id' in body).map(([name]) => name)).toEqual(['check_invite_policy_as'])
  })

  it.each([
    ['list', { chat_id: GROUP }, 'group_bots'],
    ['create', { chat_id: GROUP, name: 'Muse' }, 'create_group_bot_v2'],
    ['rotate', { bot: `user:${BOT}` }, 'rotate_bot_token'],
    ['disable', { bot: `user:${BOT}` }, 'set_bot_disabled'],
    ['delete', { bot: `user:${BOT}` }, 'remove_owned_agent'],
  ] as const)('%s passes a database error through unchanged', async (action, args, rpc) => {
    const refusal = new RpcHttpError(403, { detail: 'Only the bot creator can do this' })
    const h = harness({ [rpc]: refusal })
    await expect(h.call(action, args)).rejects.toBe(refusal)
  })
})
