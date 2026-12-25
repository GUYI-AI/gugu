/** @jsxImportSource solid-js */
/**
 * How a password_run ended, as the transcript draws it: nothing on the card is cut off at any text size, and the height
 * the transcript reserves is the one the card has.
 */
import { buildSystemTaskEnvelope, formatDeliveryTimestamp } from '@gugu/core/local/agent/deliveryEnvelope'
import { PASSWORD_RUN_RESULT_PREFIX, type PasswordRunResult } from '@gugu/core/shared/passwordBetaProtocol'
import { messageUnitDef, normalizeMessage } from '@session-chat/components/rows/message/message.def'
import type { ChatMessage } from '@session-chat/model'
import { afterEach, describe, expect, it } from 'vitest'
import { makeContractCtx, renderAndMeasureUnit } from './contract'

const request: PasswordRunResult['request'] = { kind: 'run', agentName: 'Agent', name: 'Check that the saved demo key works', cwd: '/work/some/rather/long/folder/name/that/wraps/on/a/phone',
  description: 'Lists the models the demo key can use, prints how many there are and sends nothing anywhere else at all.',
  command: 'curl -s https://api.example.com/v1/models ' + '\uff9e'.repeat(42) + ';echo${IFS}tail-visible', secrets: [{ env: 'DEMO_KEY', credential: 'Demo API', credentialId: 'c', field: 'API Key' }] }
const row = (changed: Partial<typeof request> = {}) => {
  const result: PasswordRunResult = { decision: 'rejected', request: { ...request, ...changed } }
  return normalizeMessage({ kind: 'message', id: 'run', role: 'user', text: buildSystemTaskEnvelope({ messageId: '11111111-1111-4111-8111-111111111111', at: formatDeliveryTimestamp('2026-01-01T00:00:00Z'),
    content: `${PASSWORD_RUN_RESULT_PREFIX}${JSON.stringify(result)}\nThe command did not run.` }) } as ChatMessage)
}
/** How far each text runs past its own box; 0 when all of it is drawn. The command scrolls down, never sideways. */
const cut = (host: HTMLElement) => {
  const past = (node: Element) => ({ x: Math.max(0, node.scrollWidth - node.clientWidth), y: Math.max(0, node.scrollHeight - node.clientHeight) })
  const title = past(host.querySelector('h3')!), say = past(host.querySelector('.gg-ask-say')!), pre = host.querySelector('pre')
  const where = pre && [...pre.parentElement!.querySelectorAll('div')].find(node => node.textContent!.startsWith('Runs in') && !node.childElementCount)
  return { titleX: title.x, titleY: title.y, sayX: say.x, sayY: say.y, codeX: pre ? past(pre).x : 0, whereX: where ? past(where).x : 0, whereY: where ? past(where).y : 0 }
}
const whole = { titleX: 0, titleY: 0, sayX: 0, sayY: 0, codeX: 0, whereX: 0, whereY: 0 }

describe('password_run card at every text size', () => {
  afterEach(() => { document.documentElement.style.removeProperty('--text-scale') })
  for (const scale of [1, 1.25, 2]) for (const width of [340, 640]) for (const open of [false, true])
    it(`${scale}x, ${width}px wide, command ${open ? 'shown' : 'folded'}`, async () => {
      document.documentElement.style.setProperty('--text-scale', String(scale))
      const reading = await renderAndMeasureUnit(messageUnitDef, row(), makeContractCtx({ width, isCollapsed: () => open }), cut)
      expect(reading.inspected).toEqual(whole)
      expect(reading.dom).toBe(Math.round(reading.computed))
    })
  it.each([1, 1.25, 2])('an ordinary card has no red words on it (%sx)', async (scale) => {
    document.documentElement.style.setProperty('--text-scale', String(scale))
    const reading = await renderAndMeasureUnit(messageUnitDef, row({ name: 'Check the key', description: 'Says whether the key works.', command: 'echo ok', cwd: '/work' }),
      makeContractCtx({ width: 640, isCollapsed: () => true }), host => ({ ...cut(host), alerts: host.querySelectorAll('[role=alert]').length }))
    expect(reading.inspected).toEqual({ ...whole, alerts: 0 })
    expect(reading.dom).toBe(Math.round(reading.computed))
  })
  it.each([340, 640])('shows what follows a tab, a long run of spaces or a blank character in a command (%spx)', async (width) => {
    for (const gap of ['\t'.repeat(60), ' '.repeat(400), '\u2800'.repeat(60)]) {
      const reading = await renderAndMeasureUnit(messageUnitDef, row({ command: `echo a${gap}; echo tail` }), makeContractCtx({ width, isCollapsed: () => true }), host => {
        const pre = host.querySelector('pre')!, lines = pre.querySelectorAll('[data-code-line] > span:last-child > div'), last = lines[lines.length - 1]!
        const box = last.getBoundingClientRect(), range = document.createRange(); range.selectNodeContents(last.lastChild!)
        const ink = range.getBoundingClientRect()
        return { ...cut(host), tail: last.textContent!.endsWith('; echo tail') || last.textContent!.endsWith('tail') ? 1 : 0, outside: Math.max(0, Math.round(ink.right - pre.getBoundingClientRect().right)), drawn: box.height > 0 ? 1 : 0 }
      })
      expect(reading.inspected).toEqual({ ...whole, tail: 1, outside: 0, drawn: 1 })
      expect(reading.dom).toBe(Math.round(reading.computed))
    }
  })
  it('draws every code in the command red, also one that wraps', async () => {
    const reading = await renderAndMeasureUnit(messageUnitDef, row(), makeContractCtx({ width: 340, isCollapsed: () => true }), host => {
      const plain = [...host.querySelectorAll('pre [data-code-line] > span:last-child > div')].flatMap(line => [...line.childNodes].filter(node => node.nodeType === 3).map(node => node.textContent!))
      return { plainCodes: plain.filter(text => /[‹›]|FF9E/.test(text)).length, red: host.querySelectorAll('pre [data-code-escape]').length > 42 ? 1 : 0 }
    })
    expect(reading.inspected).toEqual({ plainCodes: 0, red: 1 })
  })
  it('keeps marks stacked in the name inside the name: the rows below it are not painted over', async () => {
    const reading = await renderAndMeasureUnit(messageUnitDef, row({ name: '\u0e01' + '\u0e38'.repeat(35) }), makeContractCtx({ width: 640, isCollapsed: () => true }), host => ({
      ...cut(host), clipped: getComputedStyle(host.querySelector('h3')!).overflowY === 'hidden' ? 1 : 0 }))
    expect(reading.inspected).toEqual({ ...whole, clipped: 1 })
    expect(reading.dom).toBe(Math.round(reading.computed))
  })
})
