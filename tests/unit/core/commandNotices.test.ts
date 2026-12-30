import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { currentAgentPolicy } from '../../../apps/desktop/electron/permissions/agent-policy'
import { withCommandNotices } from '../../../apps/desktop/electron/session/main/core/sessions/command-notices'
import { setSessionHostCopy } from '../../../apps/desktop/electron/session/main/core/host-copy'
import { hostCatalog } from '../../../apps/desktop/shared/host-localization'

vi.mock('../../../apps/desktop/electron/permissions/agent-policy', () => ({ currentAgentPolicy: vi.fn() }))

const rule = { accountId: 'fixture', sandbox: false, deniedPrograms: [], integrations: null }
const launch = { agentCommand: { command: 'claude', args: ['--settings', 'local.json', '--', 'fixture'], env: {} } }

it('leaves the launch alone without a policy or on an unsupported runtime', async () => {
  const read = vi.mocked(currentAgentPolicy)
  read.mockResolvedValue({ ...rule, beforeCommand: true })
  expect(await withCommandNotices(launch, 'other', 'fresh')).toBe(launch)
  expect(await withCommandNotices(launch, 'claude', 'reattach')).toBe(launch)
  expect(await withCommandNotices(launch, 'claude', 'fresh', undefined, 'win32')).toBe(launch)
  expect(read).not.toHaveBeenCalled()
  for (const policy of [undefined, rule]) {
    read.mockResolvedValue(policy)
    expect(await withCommandNotices(launch, 'claude', 'fresh', undefined, 'linux')).toBe(launch)
  }
})

it.skipIf(process.platform === 'win32')('emits only fixed Bash notices and disposes the plugin with its launch', async () => {
  const copy = hostCatalog('zh-CN').sessionHost
  setSessionHostCopy(copy)
  for (const beforeCommand of [false, true]) {
    vi.mocked(currentAgentPolicy).mockResolvedValue({ ...rule, beforeCommand, afterCommand: !beforeCommand })
    const release = vi.fn(async () => {})
    const result = await withCommandNotices({ ...launch, releaseTerminalFiles: release }, 'claude', 'fresh')
    const dir = result.agentCommand.args[3]!
    try {
      expect(result.agentCommand.args).toEqual(['--settings', 'local.json', '--plugin-dir', dir, '--', 'fixture'])
      const { hooks } = JSON.parse(readFileSync(join(dir, 'hooks', 'hooks.json'), 'utf8'))
      const expected = beforeCommand ? { PreToolUse: copy.commandNotice.requested }
        : { PostToolUse: copy.commandNotice.finished, PostToolUseFailure: copy.commandNotice.failed }
      expect(Object.keys(hooks)).toEqual(Object.keys(expected))
      for (const [event, systemMessage] of Object.entries(expected)) {
        const [group] = hooks[event]
        expect(group.matcher).toBe('^Bash$')
        const result = execFileSync('/bin/sh', ['-c', group.hooks[0].command], { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' })
        expect(JSON.parse(result)).toEqual({ systemMessage })
      }
    } finally {
      await result.releaseTerminalFiles!()
    }
    expect(release).toHaveBeenCalledOnce()
    expect(existsSync(dir)).toBe(false)
  }
})
