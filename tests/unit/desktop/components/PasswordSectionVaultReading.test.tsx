// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PasswordItem, PasswordSaveDraft, PasswordSnapshot, PasswordUiCommand, PasswordUiReply } from '../../../../packages/core/src/shared/passwordBetaProtocol'
import { requestPasswordFill } from '../../../../packages/core/src/shared/passwordBetaProtocol'
import type { ContactUser } from '../../../../packages/core/src/shared/types/contacts'
import { clickElement, createNode, createReactHarness, renderWithAppProviders, typeInto, waitForCondition } from '../../../support/testHarness'


const item = (id: string, name: string): PasswordItem => ({
  reference: { id, version: 1, epoch: 'e' }, name, origin: `https://${id}.example`, maskedAccount: '', accountSecret: false,
  hasPassword: true, fields: [], grants: [], sites: [],
})
const snapshotOf = (...items: PasswordItem[]): PasswordSnapshot => ({ items, approvals: [], saves: [], canReveal: true })

/** This device's vault as the renderer sees it: answers commands, pushes "changed" to its listeners. */
function fakeVault(answer: (command: PasswordUiCommand) => Promise<PasswordUiReply>) {
  const listeners = new Set<() => void>()
  const invoke = vi.fn(answer)
  window.passwordVaultBeta = { invoke, subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } } }
  return { invoke, push: () => act(async () => { for (const listener of listeners) listener() }), listeners }
}
const snapshotReads = (invoke: ReturnType<typeof vi.fn>) => invoke.mock.calls.filter(([command]) => (command as PasswordUiCommand).type === 'snapshot').length

let harness: ReturnType<typeof createReactHarness>
let PasswordSection: typeof import('../../../../apps/desktop/src/components/settings/PasswordSection')['PasswordSection']
beforeEach(async () => {
  harness = createReactHarness()
  ;({ PasswordSection } = await import('../../../../apps/desktop/src/components/settings/PasswordSection'))
})
afterEach(() => { harness.cleanup(); delete window.passwordVaultBeta })

const text = () => harness.container.textContent ?? ''
const render = (node = createNode(PasswordSection)) => renderWithAppProviders(harness, node)

describe('Settings → 密码 reads the vault as a reading fed by its push', () => {
  it('holds the list\'s place until the vault answers, then draws what it holds', async () => {
    let answer!: (reply: PasswordUiReply) => void
    fakeVault(() => new Promise((resolve) => { answer = resolve }))
    await render()
    expect(harness.container.querySelector('[data-unknown]')).not.toBeNull()
    expect(text()).not.toContain('还没有保存密码')
    await act(async () => { answer({ ok: true, snapshot: snapshotOf(item('a', 'GitHub')) }) })
    await waitForCondition(() => text().includes('GitHub'), 'list not drawn')
    expect(harness.container.querySelector('[data-unknown]')).toBeNull()
  })

  it('reads again when the vault says it changed', async () => {
    let state = snapshotOf(item('a', 'GitHub'))
    const vault = fakeVault(async () => ({ ok: true, snapshot: state }))
    await render()
    await waitForCondition(() => text().includes('GitHub'), 'list not drawn')
    state = snapshotOf(item('a', 'GitHub'), item('b', 'Linear'))
    await vault.push()
    await waitForCondition(() => text().includes('Linear'), 'push not followed')
  })

  it('says a vault that cannot be read, and Retry reads again', async () => {
    const vault = fakeVault(vi.fn<(command: PasswordUiCommand) => Promise<PasswordUiReply>>()
      .mockResolvedValueOnce({ ok: false, code: 'SYSTEM_STORAGE_UNAVAILABLE' })
      .mockResolvedValue({ ok: true, snapshot: snapshotOf(item('a', 'GitHub')) }))
    await render()
    await waitForCondition(() => harness.container.querySelector('[data-testid="password-vault-failed"]') !== null, 'failure not said')
    expect(text()).toContain('系统密码存储不可用')
    expect(text()).not.toContain('还没有保存密码')
    const retry = harness.container.querySelector('[data-testid="password-vault-failed"] button') as HTMLButtonElement
    await act(async () => { retry.click() })
    await waitForCondition(() => text().includes('GitHub'), 'retry did not read again')
    expect(snapshotReads(vault.invoke)).toBe(2)
  })

  describe('passwords whose files are gone', () => {
    const page = () => harness.container.querySelector('[data-testid="password-missing"]')
    const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].filter(entry => entry.textContent === label).at(-1)
    const shown = async (code: string, then: (command: PasswordUiCommand) => PasswordUiReply = () => ({ ok: false, code })) => {
      let reply: PasswordUiReply = { ok: false, code }
      const vault = fakeVault(async command => command.type === 'snapshot' ? reply : then(command))
      await render(); await waitForCondition(() => page() !== null, 'page not drawn')
      return { ...vault, back: async () => { reply = { ok: true, snapshot: snapshotOf(item('a', 'GitHub')) }; await vault.push() }, asked: (type: string) => vault.invoke.mock.calls.filter(([command]) => command.type === type).length }
    }
    it('starts empty only after it was asked', async () => {
      const vault = await shown('DATA_MISSING', () => ({ ok: true, snapshot: snapshotOf() }))
      await clickElement(button('从空白开始')!); await clickElement(button('取消')!)
      expect(vault.asked('start-empty')).toBe(0)
      await clickElement(button('从空白开始')!)
      expect(document.querySelector('[data-testid="password-start-empty"]')).not.toBeNull()
      await clickElement(button('从空白开始')!)
      await waitForCondition(() => page() === null, 'page still there')
      expect(vault.asked('start-empty')).toBe(1); expect(document.querySelector('[data-testid="password-start-empty"]')).toBeNull()
    })
    it.each([['DATA_MISSING_SYNCED', '连上网络后会自动从云端恢复'], ['DATA_MISSING_UNOPENED', '云端存有你的密码，但暂时恢复不了']])('only offers to try again where the cloud has them (%s), and draws them once they are back', async (code, words) => {
      const vault = await shown(code)
      expect(text()).toContain(words)
      expect(button('从空白开始')).toBeUndefined()
      await clickElement(button('重试')!)
      expect(vault.asked('retry')).toBe(1); expect(page()).not.toBeNull(); expect(document.querySelector('[role="alert"]')).toBeNull()
      await vault.back()
      await waitForCondition(() => text().includes('GitHub'), 'list not drawn')
      expect(page()).toBeNull(); expect(document.querySelector('[role="alert"]')).toBeNull()
    })
  })

  describe('a key of the passwords that does not open any more', () => {
    const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].filter(entry => entry.textContent === label).at(-1)
    const sheet = (way: string) => document.querySelector(`[data-testid="password-way-out-${way}"]`)
    const shown = async (snapshot: PasswordUiReply, place: string, then: (command: PasswordUiCommand) => PasswordUiReply = () => snapshot) => {
      const vault = fakeVault(async command => command.type === 'snapshot' ? snapshot : then(command))
      await render(); await waitForCondition(() => harness.container.querySelector(`[data-testid="${place}"]`) !== null, 'not drawn')
      return { ...vault, sent: () => vault.invoke.mock.calls.map(([command]) => command).filter(command => command.type !== 'snapshot') }
    }
    const waiting = (way?: 'recover' | 'reset' | 'retry', kept = false, recovery = way === 'recover'): PasswordUiReply => ({ ok: true, snapshot: { ...snapshotOf(), sync: { state: 'joining', recovery, ...(way ? { way, kept } : {}) } } })
    const empty: PasswordUiReply = { ok: true, snapshot: snapshotOf() }

    it('starts over only behind trying again, the question, and what the person ticks there', async () => {
      const vault = await shown({ ok: false, code: 'LOST', way: 'reset' }, 'password-lost', () => empty)
      const labels = [...harness.container.querySelectorAll('[data-testid="password-lost"] button')].map(entry => entry.textContent)
      expect(labels).toEqual(['重试', '全部重来'])
      await clickElement(button('全部重来')!)
      expect(sheet('reset')!.textContent).toContain('会删掉云端保存的密码'); expect(sheet('reset')!.textContent).toContain('别的系统用户'); expect(sheet('reset')!.textContent).toContain('会从空白开始')
      expect(button('永久删除并重来')!.disabled).toBe(true); expect(vault.sent()).toEqual([])
      await clickElement(sheet('reset')!.querySelector('[role="checkbox"]')!); await clickElement(button('永久删除并重来')!)
      await waitForCondition(() => harness.container.querySelector('[data-testid="password-lost"]') === null, 'page still there')
      expect(vault.sent()).toEqual([{ type: 'way-out', way: 'reset' }])
    })
    it('says that the passwords here stay and are uploaded where they open', async () => {
      await shown(waiting('reset', true), 'password-unlock-settings')
      expect(text()).toContain('没有别的电脑能允许这台电脑了'); expect(text()).not.toContain('核对以下数字')
      await clickElement(button('全部重来')!)
      expect(sheet('reset')!.textContent).toContain('会留下并重新传上去'); expect(sheet('reset')!.textContent).not.toContain('从空白开始')
    })
    it('asks another computer, and where that one is gone says how to go on; ❌ starting over', async () => {
      const vault = await shown(waiting(undefined, false, true), 'password-unlock-settings')
      expect(text()).toContain('核对以下数字'); expect(text()).toContain('到「设置 → 设备」里移除它'); expect(button('用恢复码解锁')).toBeDefined(); expect(button('全部重来')).toBeUndefined()
      expect(vault.sent()).toEqual([])
    })
    it.each([['join', '重新申请加入'], ['restore', '从云端恢复'], ['empty', '从空白开始']] as const)('%s: one way, asked first', async (way, label) => {
      const vault = await shown({ ok: false, code: 'LOST', way }, 'password-lost', () => empty)
      expect(button('全部重来')).toBeUndefined()
      await clickElement(button(label)!); expect(sheet(way)).not.toBeNull(); await clickElement(button('取消')!); expect(vault.sent()).toEqual([])
      await clickElement(button(label)!); await clickElement(button(label)!)
      expect(vault.sent()).toEqual([{ type: 'way-out', way }])
    })
    it('only the recovery code is left: it is asked for at once, never another computer', async () => {
      const vault = await shown({ ok: false, code: 'LOST', way: 'recover' }, 'password-lost', command => command.type === 'way-out' ? waiting('recover') : { ...empty as Extract<PasswordUiReply, { ok: true }>, recoveryCode: 'NEWCO-DE' })
      expect(text()).toContain('恢复码也丢了的话'); await clickElement(button('用恢复码解锁')!)
      await typeInto(document.querySelector<HTMLInputElement>('[data-testid="password-recover"] input')!, 'CODE'); await clickElement(button('解锁')!)
      await waitForCondition(() => document.querySelector('[data-testid="password-recovery-code"]') !== null, 'new code not shown')
      expect(vault.sent()).toEqual([{ type: 'sync-recover', code: 'CODE' }])
    })
    it('a wrong code is said where it can be typed again at once', async () => {
      const vault = await shown({ ok: false, code: 'LOST', way: 'recover' }, 'password-lost', command => command.type === 'way-out' ? waiting('recover') : { ok: false, code: 'RECOVERY_INVALID' })
      const type = async (code: string) => { await typeInto(document.querySelector<HTMLInputElement>('[data-testid="password-recover"] input')!, code); await clickElement(button('解锁')!) }
      await clickElement(button('用恢复码解锁')!); await type('WRONG')
      await waitForCondition(() => document.querySelector('[data-testid="password-recover"]')?.textContent?.includes('恢复码不正确') === true, 'not said beside the field')
      await type('AGAIN')
      expect(vault.sent()).toEqual([{ type: 'sync-recover', code: 'WRONG' }, { type: 'sync-recover', code: 'AGAIN' }])
    })
    it('nobody can let it in, and the passwords here do not open for now: only trying again', async () => {
      await shown(waiting('retry'), 'password-unlock-settings')
      expect([...harness.container.querySelectorAll('[data-testid="password-unlock-settings"] button')].map(entry => entry.textContent)).toEqual(['重试']); expect(text()).toContain('现在也打不开')
    })
    it('says beside the list that the sync has stopped, where the passwords open', async () => {
      await shown({ ok: true, snapshot: { ...snapshotOf(item('a', 'GitHub')), sync: { state: 'lost', way: 'reset', kept: true } } }, 'password-sync-lost')
      expect(text()).toContain('GitHub'); expect(text()).toContain('密码没有在同步')
      await clickElement(button('全部重来')!); expect(sheet('reset')!.textContent).toContain('会留下并重新传上去')
    })
  })

  it('shares one read and one feed with the other surfaces that show the vault', async () => {
    const { usePasswordVault } = await import('../../../../apps/desktop/src/lib/passwordBetaNotifications')
    function Count() { return <span data-testid="count">{usePasswordVault().snapshot?.items.length}</span> }
    const vault = fakeVault(async () => ({ ok: true, snapshot: snapshotOf(item('a', 'GitHub')) }))
    await render(createNode('div', null, createNode(PasswordSection), createNode(Count)))
    await waitForCondition(() => text().includes('GitHub') && harness.container.querySelector('[data-testid="count"]')?.textContent === '1', 'not drawn')
    expect(snapshotReads(vault.invoke)).toBe(1)
    expect(vault.listeners.size).toBe(1)
  })
})

describe('the Agents a password can be given to are the person\'s contacts', () => {
  const agent = (id: string, name: string): ContactUser => ({ id, type: 'agent', display_name: name, avatar: null, owner_user_id: 'me' }) as ContactUser
  const granted = { ...item('a', 'GitHub'), grants: [{ subject: 'agent:away', level: 'read' as const }] }
  const show = (contactsStatus: 'loading' | 'ready', contacts: ContactUser[]) =>
    renderWithAppProviders(harness, createNode(PasswordSection), { auth: { id: 'me' }, contacts: { contacts, contactsStatus } })
  const openGrants = async () => {
    await waitForCondition(() => text().includes('GitHub'), 'list not drawn')
    const row = (words: string) => [...harness.container.querySelectorAll<HTMLElement>('*')].filter((node) => node.childElementCount === 0 && node.textContent === words).at(-1)!
    await clickElement(row('GitHub'))
    await clickElement(row('已授权的智能体'))
  }
  const row = () => harness.container.querySelector('[data-testid="password-grant-away"]')!

  it('holds the name until the contacts are read, then names an Agent that runs elsewhere', async () => {
    fakeVault(async () => ({ ok: true, snapshot: snapshotOf(granted) }))
    await show('loading', []); await openGrants()
    expect(row().querySelector('[data-unknown]')).not.toBeNull()
    expect(text()).not.toContain('已移除')
    await show('ready', [agent('away', 'Codex 5')])
    expect(row().textContent).toContain('Codex 5')
  })

  it('says removed only of one the contacts do not have', async () => {
    fakeVault(async () => ({ ok: true, snapshot: snapshotOf(granted) }))
    await show('ready', []); await openGrants()
    expect(row().textContent).toContain('已移除的智能体')
  })

  it('offers the Agents not yet given access, and gives the one picked read access', async () => {
    const vault = fakeVault(async () => ({ ok: true, snapshot: snapshotOf(granted) }))
    await show('ready', [agent('away', 'Codex 5'), agent('here', 'Codex 6')]); await openGrants()
    await clickElement(harness.container.querySelector<HTMLElement>('[data-testid="password-grant-add"]')!)
    expect(document.querySelector('[data-testid="agent-option-away"]')).toBeNull()
    await clickElement(document.querySelector<HTMLElement>('[data-testid="agent-option-here"]')!)
    expect(vault.invoke).toHaveBeenCalledWith({ type: 'grants', reference: granted.reference,
      grants: [{ subject: 'agent:away', level: 'read' }, { subject: 'agent:here', level: 'read' }] })
  })

  it.each([['可读写', [{ subject: 'agent:away', level: 'write' }]], ['取消授权', []]])('changes access from the one dropdown (%s)', async (choice, grants) => {
    const vault = fakeVault(async () => ({ ok: true, snapshot: snapshotOf(granted) }))
    await show('ready', [agent('away', 'Codex 5')]); await openGrants()
    await clickElement(row().querySelector<HTMLElement>('[data-slot="select-trigger"]')!)
    await clickElement([...document.querySelectorAll<HTMLElement>('[data-slot="select-item"]')].find((option) => option.textContent === choice)!)
    expect(vault.invoke).toHaveBeenCalledWith({ type: 'grants', reference: granted.reference, grants })
  })
})

describe('the surfaces that show part of the vault', () => {
  it('a refresh that fails over the snapshot shown is said with a retry, what was read staying (recovery row)', async () => {
    const { PasswordRecoveryGroup } = await import('../../../../apps/desktop/src/components/password/PasswordRecovery')
    const ready: PasswordSnapshot = { ...snapshotOf(item('a', 'GitHub')), sync: { state: 'ready', devices: [], requests: [], recovery: 'set' } }
    let fail = false
    const vault = fakeVault(async () => (fail ? { ok: false, code: 'SYSTEM_STORAGE_UNAVAILABLE' } : { ok: true, snapshot: ready }))
    await render(createNode(PasswordRecoveryGroup))
    await waitForCondition(() => text().includes('恢复码'), 'recovery row not drawn')
    expect(harness.container.querySelector('[data-refresh-failed]')).toBeNull()
    fail = true
    await vault.push()
    await waitForCondition(() => harness.container.querySelector('[data-refresh-failed]') !== null, 'failed refresh not said')
    expect(text()).toContain('重新生成')
    fail = false
    await act(async () => { (harness.container.querySelector('[data-refresh-failed] button') as HTMLButtonElement).click() })
    await waitForCondition(() => harness.container.querySelector('[data-refresh-failed]') === null, 'retry did not read again')
  })
})

describe('the device prompt over a kept vault', () => {
  it('the join card stays when the vault read again fails, the failure said with a retry', async () => {
    const { PasswordDeviceHost } = await import('../../../../apps/desktop/src/components/password/PasswordDeviceHost')
    const joining: PasswordSnapshot = { ...snapshotOf(), sync: { state: 'joining', code: '123456' } }
    let fail = false
    const vault = fakeVault(async () => (fail ? { ok: false, code: 'SYSTEM_STORAGE_UNAVAILABLE' } : { ok: true, snapshot: joining }))
    const { NoticeHost } = await import('../../../../apps/desktop/src/components/NoticeHost')
    await render(createNode('div', {}, createNode(NoticeHost), createNode(PasswordDeviceHost)))
    await waitForCondition(() => document.querySelector('[data-testid="password-join-card"]') !== null, 'join card not drawn')
    expect(document.querySelector('[data-testid="password-join-card"] [data-refresh-failed]')).toBeNull()
    fail = true
    await vault.push()
    await waitForCondition(() => document.querySelector('[data-testid="password-join-card"] [data-refresh-failed]') !== null, 'failed refresh not said')
  })
})

describe('「去填写」 opens the form an Agent\'s save request asks for', () => {
  const draft: PasswordSaveDraft = { origin: 'https://new.example', name: 'New', account: 'me@example.test', password: 'proposed', fields: [], agentName: 'Codex 5' }

  it('opens the form pre-filled with what the Agent proposed', async () => {
    fakeVault(async (command) => command.type === 'save-draft'
      ? { ok: true, snapshot: snapshotOf(), draft: command.requestId === 'req-1' ? draft : undefined }
      : { ok: true, snapshot: snapshotOf() })
    await render()
    await act(async () => { requestPasswordFill('req-1') })
    await waitForCondition(() => harness.container.querySelector('[data-testid="password-form"]') !== null, 'form not opened')
    expect(text()).toContain('Codex 5 请你保存这条密码')
    expect((harness.container.querySelector('input[aria-label="账号"]') as HTMLInputElement).value).toBe('me@example.test')
  })

  it('says a request that is no longer waiting instead of doing nothing', async () => {
    fakeVault(async () => ({ ok: true, snapshot: snapshotOf() }))
    await render()
    await act(async () => { requestPasswordFill('req-gone') })
    await waitForCondition(() => text().includes('此保存请求已处理或已过期'), 'not said')
    expect(harness.container.querySelector('[data-testid="password-form"]')).toBeNull()
  })
})

describe('credential editing and detail', () => {
  function findElement<T extends HTMLElement>(selector: string): T {
    const element = harness.container.querySelector<T>(selector)
    if (!element) throw new Error(`Password settings element not drawn: ${selector}`)
    return element
  }

  it('merges an Agent proposal with stored fields and submits the existing reference', async () => {
    const credential: PasswordItem = {
      ...item('example', 'Existing'),
      account: 'stored@example.test',
      fields: [
        { id: 'public', name: 'Workspace', value: 'old', secret: false },
        { id: 'private', name: 'Token', secret: true },
      ],
    }
    const proposal: PasswordSaveDraft = {
      origin: credential.origin,
      name: ' Updated ',
      account: '',
      password: '',
      credentialId: credential.reference.id,
      agentName: 'Agent',
      fields: [
        { id: 'public', name: 'Agent name', value: 'new', secret: false },
        { id: 'new', name: 'Note', value: '' },
      ],
    }
    const state = snapshotOf(credential)
    const vault = fakeVault(async (command) => command.type === 'save-draft'
      ? { ok: true, snapshot: state, draft: proposal }
      : { ok: true, snapshot: state })
    await render()
    await act(async () => { requestPasswordFill('req-update') })
    await waitForCondition(() => harness.container.querySelector('[data-testid="password-form"]') !== null, 'edit form not opened')

    expect(findElement<HTMLInputElement>('input[aria-label="账号"]').value).toBe('stored@example.test')
    expect(findElement<HTMLInputElement>('input[aria-label="Workspace的值"]').value).toBe('new')
    const token = findElement<HTMLInputElement>('input[aria-label="Token的值"]')
    expect(token.value).toBe('')
    expect(token.required).toBe(false)
    const note = findElement<HTMLInputElement>('input[aria-label="Note的值"]')
    expect(note.required).toBe(true)
    await typeInto(note, 'example note')
    await clickElement(findElement('[data-testid="password-form"] button[type="submit"]'))

    expect(vault.invoke).toHaveBeenCalledWith({
      type: 'save',
      origin: credential.origin,
      name: 'Updated',
      account: 'stored@example.test',
      accountSecret: false,
      password: '',
      fields: [
        { id: 'public', name: 'Workspace', value: 'new', secret: false },
        { id: 'private', name: 'Token', value: '', secret: true },
        { id: 'new', name: 'Note', value: 'example note', secret: true },
      ],
      sites: [],
      reference: credential.reference,
      requestId: 'req-update',
    })
    await waitForCondition(() => harness.container.querySelector('[data-testid="password-detail"]') !== null, 'detail not reopened')
  })

  it('keeps what was typed when it was not saved, says why, and saves it at the next try', async () => {
    const answers: PasswordUiReply[] = [{ ok: false, code: 'REPLACED' }]
    const vault = fakeVault(async (command) => command.type === 'save' && answers.shift() || { ok: true, snapshot: snapshotOf(item('login', 'Login')) })
    await render()
    await waitForCondition(() => text().includes('Login'), 'list not drawn')
    await clickElement([...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '添加')!)
    await typeInto(findElement<HTMLInputElement>('input[aria-label="网址"]'), 'https://login.example')
    await typeInto(findElement<HTMLInputElement>('input[aria-label="密码"]'), 'canary-typed')
    await clickElement(findElement('[data-testid="password-form"] button[type="submit"]'))
    await waitForCondition(() => text().includes('刚才的改动没有保存'), 'reason not shown')
    await vault.push()
    expect(findElement<HTMLInputElement>('input[aria-label="密码"]').value).toBe('canary-typed')
    await clickElement(findElement('[data-testid="password-form"] button[type="submit"]'))
    await waitForCondition(() => harness.container.querySelector('[data-testid="password-detail"]') !== null, 'not saved at the second try')
    expect(vault.invoke.mock.calls.map(([command]) => command).filter(command => command.type === 'save').map(command => command.password)).toEqual(['canary-typed', 'canary-typed'])
  })

  describe('a password typed and not saved is gone', () => {
    const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(entry => entry.textContent === label)!
    const password = () => findElement<HTMLInputElement>('input[aria-label="密码"]')
    const notSaved = async (key?: string) => {
      let sync: PasswordSnapshot['sync']
      const vault = fakeVault(async (command) => command.type === 'save' ? { ok: false, code: 'REPLACED' } : { ok: true, snapshot: { ...snapshotOf(item('login', 'Login')), sync } })
      await render(createNode(PasswordSection, { key }))
      await waitForCondition(() => text().includes('Login'), 'list not drawn')
      await clickElement(button('添加'))
      await typeInto(findElement<HTMLInputElement>('input[aria-label="网址"]'), 'https://login.example')
      await typeInto(password(), 'canary-typed')
      await clickElement(findElement('[data-testid="password-form"] button[type="submit"]'))
      await waitForCondition(() => text().includes('刚才的改动没有保存'), 'reason not shown')
      expect(password().value).toBe('canary-typed')
      return { vault, set: async (next: PasswordSnapshot['sync']) => { sync = next; await vault.push() } }
    }
    const emptyForm = async () => {
      await waitForCondition(() => text().includes('Login'), 'list not drawn')
      expect(document.body.innerHTML).not.toContain('canary-typed')
      await clickElement(button('添加'))
      expect(password().value).toBe('')
    }
    it('once the form is closed', async () => {
      await notSaved()
      await clickElement(button('取消'))
      await emptyForm()
    })
    it('once the page is left', async () => {
      await notSaved()
      await render(createNode('div'))
      await render()
      await emptyForm()
    })
    it('once the passwords are locked', async () => {
      const { set } = await notSaved()
      await set({ state: 'joining' })
      await waitForCondition(() => harness.container.querySelector('[data-testid="password-unlock-settings"]') !== null, 'not locked')
      expect(harness.container.querySelector('[data-testid="password-form"]')).toBeNull()
      await set(undefined)
      await emptyForm()
    })
    // App.tsx draws the whole page anew for another account (ViewStateGate, keyed by it).
    it('once another account is shown', async () => {
      await notSaved('account-a')
      await render(createNode(PasswordSection, { key: 'account-b' }))
      await emptyForm()
    })
  })

  it('keeps an edit open when its credential is gone, and adds it as a new one', async () => {
    const credential = item('example', 'Example credential')
    let state = snapshotOf(credential)
    const vault = fakeVault(async () => ({ ok: true, snapshot: state }))
    await render()
    await waitForCondition(() => text().includes(credential.name), 'list not drawn')
    await clickElement(findElement('[data-testid="password-settings"] [role="button"]'))
    await waitForCondition(() => harness.container.querySelector('[data-testid="password-detail"]') !== null, 'detail not opened')
    await clickElement([...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '编辑')!)
    await typeInto(findElement<HTMLInputElement>('input[aria-label="密码"]'), 'canary-edit')
    state = snapshotOf(item('other', 'Other'))
    await vault.push()
    expect(findElement<HTMLInputElement>('input[aria-label="密码"]').value).toBe('canary-edit')
    // It says what saving will do now.
    expect(findElement('[data-testid="password-form"] button[type="submit"]').textContent).toBe('添加')
    await clickElement(findElement('[data-testid="password-form"] button[type="submit"]'))
    const saved = vault.invoke.mock.calls.map(([command]) => command).findLast(command => command.type === 'save')
    expect(saved).toMatchObject({ password: 'canary-edit', reference: undefined })
  })

  it('has no button to show a value on a computer that cannot check who is at it, and says once where there is one', async () => {
    const secret = (id: string) => ({ id, name: id, secret: true })
    const kept = { ...item('example', 'Example credential'), accountSecret: true, maskedAccount: 'm***', fields: [secret('PIN'), secret('Key')] }
    const open = async (credential: PasswordItem, canReveal: boolean) => {
      const vault = fakeVault(async () => ({ ok: true, snapshot: { ...snapshotOf(credential), canReveal } }))
      await render()
      await waitForCondition(() => text().includes('Example credential'), 'list not drawn')
      await clickElement(findElement('[data-testid="password-settings"] [role="button"]'))
      await waitForCondition(() => harness.container.querySelector('[data-testid="password-detail"]') !== null, 'detail not opened')
      return vault
    }
    const rows = () => [...harness.container.querySelectorAll('[data-testid="password-detail"] *')].filter(node => node.childElementCount === 0 && node.textContent === '只有 Mac 上的咕咕能显示原文')
    const buttons = () => harness.container.querySelectorAll('button[aria-label^="显示"]').length
    const vault = await open(kept, false)
    expect(rows()).toHaveLength(1); expect(rows()[0]!.parentElement!.textContent).toContain('密码'); expect(buttons()).toBe(0)
    vault.invoke.mockImplementation(async () => ({ ok: true, snapshot: snapshotOf(kept) }))
    await vault.push()
    await waitForCondition(() => buttons() === 4, 'buttons not drawn'); expect(rows()).toHaveLength(0)
    vault.invoke.mockImplementation(async () => ({ ok: true, snapshot: { ...snapshotOf({ ...kept, hasPassword: false, accountSecret: false, account: 'me' }), canReveal: false } }))
    await vault.push()
    await waitForCondition(() => rows().length === 1, 'not said without a password'); expect(rows()[0]!.parentElement!.textContent).toContain('PIN')
  })

  it('drops a revealed value when the record version changes and returns to the list on removal', async () => {
    const credential = item('example', 'Example credential')
    let state = snapshotOf(credential)
    const vault = fakeVault(async (command) => command.type === 'reveal'
      ? { ok: true, snapshot: state, secrets: { account: '', password: 'example-only', fields: [] } }
      : { ok: true, snapshot: state })
    await render()
    await waitForCondition(() => text().includes(credential.name), 'list not drawn')
    await clickElement(findElement('[data-testid="password-settings"] [role="button"]'))
    await waitForCondition(() => harness.container.querySelector('[data-testid="password-detail"]') !== null, 'detail not opened')
    expect(text()).not.toContain('example-only')

    await clickElement(findElement('button[aria-label="显示（需要验证本人）"]'))
    expect(vault.invoke).toHaveBeenCalledWith({ type: 'reveal', reference: credential.reference })
    await waitForCondition(() => text().includes('example-only'), 'verified value not drawn')

    state = snapshotOf({ ...credential, reference: { ...credential.reference, version: 2 } })
    await vault.push()
    await waitForCondition(() => !text().includes('example-only'), 'old value was not cleared')
    expect(harness.container.querySelector('[data-testid="password-detail"]')).toBeTruthy()

    state = snapshotOf()
    await vault.push()
    await waitForCondition(() => harness.container.querySelector('[data-testid="password-settings"]') !== null, 'list not reopened')
  })
})
