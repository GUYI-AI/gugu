import { describe, expect, it } from 'vitest'
import { provider as antigravity } from './impl/antigravity'
import { ANTIGRAVITY_LAUNCH_SCRIPT } from './impl/antigravity/session-bundle'
import { provider as copilot } from './impl/copilot'
import { provider as cursor } from './impl/cursor'
import { provider as kimi } from './impl/kimi'
import { provider as mimocode } from './impl/mimocode'
import { provider as pi } from './impl/pi'
import { provider as qoder } from './impl/qoder'
import { provider as qwen } from './impl/qwen'

const model = "provider/model 'two words'"
const ownAccount = { model, ownAccount: true }
const selected = { ...ownAccount, effort: 'high' }
// Every launch turns the harness's own question tool off.
const noAsk = '--no-ask-user'
const qoderNoAsk = '--disallowed-tools=AskUserQuestion'
const cursorNoAsk = ['--exclude-tools', 'ask_question_tool_call']
const qwenNoAsk = '--exclude-tools=ask_user_question,ask_user_question_async,wait_for_user_input'

describe('terminal launch model and reasoning selection', () => {
  it.each([
    ['cursor', cursor, ['/fixture/cursor', ...cursorNoAsk, '--model', model]],
    ['copilot', copilot, ['/fixture/copilot', noAsk, '--model', model, '--effort', 'high']],
    ['qoder', qoder, ['/fixture/qoder', qoderNoAsk, '--model', model, '--reasoning-effort', 'high']],
    ['qwen', qwen, ['/fixture/qwen', qwenNoAsk, '--model', model]],
    ['kimi', kimi, ['/fixture/kimi', '--model', model]],
  ] as const)('uses the selected own-account model for %s without splitting it', (_id, provider, expected) => {
    const { command, args } = provider.behavior.prompt!.buildCommand({ ...selected, permissionMode: 'edit', cli: expected[0] })
    expect([command, ...args]).toEqual(expected)
  })

  it.each([
    ['copilot', copilot, [noAsk, '--effort', 'high']],
    ['qoder', qoder, [qoderNoAsk, '--reasoning-effort', 'high']],
    ['qwen', qwen, [qwenNoAsk]],
    ['kimi', kimi, []],
    ['cursor', cursor, cursorNoAsk],
    ['mimocode', mimocode, ['--variant', 'high']],
  ] as const)('does not take over a non-native model for %s', (_id, provider, expected) => {
    const command = provider.behavior.prompt!.buildCommand({ permissionMode: 'edit', cli: '/fixture/cli', model: 'raw-gateway-model', effort: 'high' })
    expect(command.args).toEqual(expected)
  })

  it('replaces only competing model flags, including alias; preserves unrelated and positional arguments', () => {
    const command = qwen.behavior.prompt!.buildCommand({ ...ownAccount, permissionMode: 'edit', cli: '/fixture/qwen',
      extraArgs: ['--model=old-long', '-m', 'old-short', '--marker', '--', '--model=literal'] })
    expect(command.args).toEqual([qwenNoAsk, '--model', model, '--marker', '--', '--model=literal'])
  })

  it('does not append a model token masquerading as an option', () => {
    const command = qwen.behavior.prompt!.buildCommand({ ...ownAccount, model: '--debug', permissionMode: 'edit', cli: '/fixture/qwen' })
    expect(command.args).toEqual([qwenNoAsk])
  })

  it('passes Pi an accepted startup thinking level just once, including resume', () => {
    const command = pi.behavior.prompt!.buildCommand({ permissionMode: 'edit', cli: '/fixture/pi', ownAccount: true, model: 'pi/model-a',
      effort: 'high', extraArgs: ['--thinking', 'low'], isResuming: true, providerSessionId: 'resume-pi' })
    expect(command.args).toEqual(['--session', 'resume-pi', '--model', 'pi/model-a', '--thinking', 'high'])
  })

  it.skipIf(process.platform === 'win32')('passes Antigravity an accepted startup level after the shell wrapper', () => {
    const command = antigravity.behavior.prompt!.buildCommand({ permissionMode: 'edit', cli: '/fixture/agy', ownAccount: true, model: 'agy/model-a', effort: 'xhigh',
      extraArgs: ['--effort=low'], isResuming: true, providerSessionId: 'resume-agy' })
    expect(command.command).toEqual('/bin/sh')
    expect(command.args.slice(2)).toEqual(['/fixture/agy', '--conversation', 'resume-agy', '--mode', 'accept-edits',
      '--model', 'agy/model-a', '--effort', 'xhigh'])
  })

  it.each([
    ['platform', 'platform/model', 'high'],
    ['custom', 'custom/model', 'high'],
    ['no model selected', '', 'high'],
    ['default effort', '', ''],
  ] as const)('keeps legacy Pi and Antigravity argv byte-for-byte for %s', (_route, model, effort) => {
    const context = { permissionMode: 'edit', model, effort } as const
    const modelArgs = model ? ['--model', model] : []
    const piExtra = ['--thinking', 'low', '--marker', '--', '--thinking=literal']
    const command = pi.behavior.prompt!.buildCommand({ ...context, cli: '/fixture/pi', extraArgs: piExtra })
    expect([command.command, ...command.args]).toEqual(['/fixture/pi', ...modelArgs, ...piExtra])
    if (process.platform !== 'win32') {
      const agyExtra = ['--effort=low', '--marker', '--', '--effort=literal']
      const command = antigravity.behavior.prompt!.buildCommand({ ...context, cli: '/fixture/agy', extraArgs: agyExtra })
      expect([command.command, ...command.args]).toEqual(['/bin/sh', '-c', ANTIGRAVITY_LAUNCH_SCRIPT,
        '/fixture/agy', '--mode', 'accept-edits', ...modelArgs, ...agyExtra])
    }
  })

  it.skipIf(process.platform === 'win32')('does not add an Antigravity effort flag to a platform command', () => {
    const command = antigravity.behavior.prompt!.buildCommand({
      permissionMode: 'edit', cli: '/fixture/agy', model: 'platform/model', effort: 'xhigh',
    })
    expect(command.args.slice(2)).toEqual(['/fixture/agy', '--mode', 'accept-edits', '--model', 'platform/model'])
  })

  it('passes own-account effort without requiring an explicit model', () => {
    const ctx = { permissionMode: 'edit', model: '', effort: 'high', ownAccount: true } as const
    expect(pi.behavior.prompt!.buildCommand({ ...ctx, cli: '/fixture/pi' }).args).toEqual(['--thinking', 'high'])
    if (process.platform !== 'win32') {
      expect(antigravity.behavior.prompt!.buildCommand({ ...ctx, cli: '/fixture/agy' }).args.slice(2))
        .toEqual(['/fixture/agy', '--mode', 'accept-edits', '--effort', 'high'])
    }
  })

  it('does not emit invalid Pi or Antigravity levels', () => {
    const command = pi.behavior.prompt!.buildCommand({ permissionMode: 'edit', cli: '/fixture/pi', ownAccount: true, model: '', effort: 'unsupported' })
    expect(command.args).toEqual([])
    if (process.platform !== 'win32') {
      const agy = antigravity.behavior.prompt!.buildCommand({ permissionMode: 'edit', cli: '/fixture/agy', ownAccount: true, model: '', effort: 'unsupported' })
      expect(agy.args.slice(2)).toEqual(['/fixture/agy', '--mode', 'accept-edits'])
    }
  })
})
