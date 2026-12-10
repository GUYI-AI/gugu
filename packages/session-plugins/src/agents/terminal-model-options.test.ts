import { describe, expect, it } from 'vitest'
import { provider as antigravity } from './impl/antigravity'
import { provider as copilot } from './impl/copilot'
import { provider as cursor } from './impl/cursor'
import { provider as kimi } from './impl/kimi'
import { provider as mimocode } from './impl/mimocode'
import { provider as pi } from './impl/pi'
import { provider as qoder } from './impl/qoder'
import { provider as qwen } from './impl/qwen'

const model = "provider/model 'two words'"
const nativeModel = { model: 'raw-model', nativeModel: model }
const selected = { ...nativeModel, effort: 'high' }

describe('terminal launch model and reasoning selection', () => {
  it.each([
    ['cursor', cursor, ['/fixture/cursor', '--model', model]],
    ['copilot', copilot, ['/fixture/copilot', '--model', model, '--effort', 'high']],
    ['qoder', qoder, ['/fixture/qoder', '--model', model, '--reasoning-effort', 'high']],
    ['qwen', qwen, ['/fixture/qwen', '--model', model]],
    ['kimi', kimi, ['/fixture/kimi', '--model', model]],
  ] as const)('uses the selected own-account model for %s without splitting it', (_id, provider, expected) => {
    const { command, args } = provider.behavior.prompt!.buildCommand({ ...selected, permissionMode: 'edit', cli: expected[0] })
    expect([command, ...args]).toEqual(expected)
  })

  it.each([
    ['copilot', copilot, ['--effort', 'high']],
    ['qoder', qoder, ['--reasoning-effort', 'high']],
    ['qwen', qwen, []],
    ['kimi', kimi, []],
    ['cursor', cursor, []],
    ['mimocode', mimocode, ['--variant', 'high']],
  ] as const)('does not take over a non-native model for %s', (_id, provider, expected) => {
    const command = provider.behavior.prompt!.buildCommand({ permissionMode: 'edit', cli: '/fixture/cli', model: 'raw-gateway-model', effort: 'high' })
    expect(command.args).toEqual(expected)
  })

  it('replaces only competing model flags, including alias; preserves unrelated and positional arguments', () => {
    const command = qwen.behavior.prompt!.buildCommand({ ...nativeModel, permissionMode: 'edit', cli: '/fixture/qwen',
      extraArgs: ['--model=old-long', '-m', 'old-short', '--marker', '--', '--model=literal'] })
    expect(command.args).toEqual(['--model', model, '--marker', '--', '--model=literal'])
  })

  it('does not append a model token masquerading as an option', () => {
    const command = qwen.behavior.prompt!.buildCommand({ ...nativeModel, nativeModel: '--debug', permissionMode: 'edit', cli: '/fixture/qwen' })
    expect(command.args).toEqual([])
  })

  it('passes Pi an accepted startup thinking level just once, including resume', () => {
    const command = pi.behavior.prompt!.buildCommand({ permissionMode: 'edit', cli: '/fixture/pi', model: 'pi/model-a',
      effort: 'high', extraArgs: ['--thinking', 'low'], isResuming: true, providerSessionId: 'resume-pi' })
    expect(command.args).toEqual(['--session', 'resume-pi', '--model', 'pi/model-a', '--thinking', 'high'])
  })

  it.skipIf(process.platform === 'win32')('passes Antigravity an accepted startup level after the shell wrapper', () => {
    const command = antigravity.behavior.prompt!.buildCommand({ permissionMode: 'edit', cli: '/fixture/agy', model: 'agy/model-a', effort: 'xhigh',
      extraArgs: ['--effort=low'], isResuming: true, providerSessionId: 'resume-agy' })
    expect(command.command).toEqual('/bin/sh')
    expect(command.args.slice(2)).toEqual(['/fixture/agy', '--conversation', 'resume-agy', '--mode', 'accept-edits',
      '--model', 'agy/model-a', '--effort', 'xhigh'])
  })

  it('does not emit invalid Pi or Antigravity levels', () => {
    const command = pi.behavior.prompt!.buildCommand({ permissionMode: 'edit', cli: '/fixture/pi', model: '', effort: 'unsupported' })
    expect(command.args).toEqual([])
    if (process.platform !== 'win32') {
      const agy = antigravity.behavior.prompt!.buildCommand({ permissionMode: 'edit', cli: '/fixture/agy', model: '', effort: 'unsupported' })
      expect(agy.args.slice(2)).toEqual(['/fixture/agy', '--mode', 'accept-edits'])
    }
  })
})
