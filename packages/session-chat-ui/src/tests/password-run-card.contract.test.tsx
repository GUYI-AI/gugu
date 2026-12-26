/** @jsxImportSource solid-js */
/**
 * How a password_run ended, as the transcript draws it: nothing on the card is cut off at any text size, and the height
 * the transcript reserves is the one the card has.
 */
import { buildSystemTaskEnvelope, formatDeliveryTimestamp } from '@gugu/core/local/agent/deliveryEnvelope'
import { PASSWORD_RUN_RESULT_PREFIX, type PasswordRunResult } from '@gugu/core/shared/passwordBetaProtocol'
import { DEFAULT_CONFIG } from '@session-chat/core/config'
import { applySoftWraps, measureSoftWrap } from '@session-chat/core/measure/soft-wrap'
import { messageUnitDef, normalizeMessage } from '@session-chat/components/rows/message/message.def'
import { defaultChatTranslator } from '@session-chat/localization'
import type { ChatMessage } from '@session-chat/model'
import { mountPasswordRequestCard } from '@session-chat/password-card-mount'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { page } from 'vitest/browser'
import '../../../../apps/desktop/src/session/renderer/index.css'
import '../../../../apps/desktop/src/styles/sarasa-mono.css'
import sessionFrame from '../../../../apps/desktop/src/components/sessionpage/EmdashSessionFrame.tsx?raw'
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
  const title = past(host.querySelector('h3')!), say = past(host.querySelector('.gg-ask-say')!), pre = host.querySelector('[data-run-command]')
  const where = host.querySelector('[data-run-folder]')
  return { titleX: title.x, titleY: title.y, sayX: say.x, sayY: say.y, codeX: pre ? past(pre).x : 0, whereX: where ? past(where).x : 0, whereY: where ? past(where).y : 0,
    ligatures: pre && getComputedStyle(pre).fontVariantLigatures !== 'none' ? 1 : 0,
    // Lines the browser broke again, where the card did not: no ↪ there, and no mark of a space.
    brokenAgain: [...pre?.querySelectorAll('[data-code-line] > span:last-child > div') ?? []].filter(line => (line as HTMLElement).offsetHeight !== 20).length + [...where?.children ?? []].filter(line => (line as HTMLElement).offsetHeight !== 18).length }
}
const whole = { titleX: 0, titleY: 0, sayX: 0, sayY: 0, codeX: 0, whereX: 0, whereY: 0, ligatures: 0, brokenAgain: 0 }

describe('password_run card at every text size', () => {
  // The app's own rules for a session page, which set fonts with !important: what is measured here has to survive them.
  beforeAll(async () => {
    const style = document.createElement('style')
    style.textContent = sessionFrame.split('const GUGU_SKIN_BRIDGE_CSS = `')[1]!.split('`')[0]!
    expect(style.textContent).toContain('.gugu-skin pre')
    document.head.append(style)
    document.body.classList.add('gugu-skin', 'emlight')
    document.body.setAttribute('data-chat-root', '')
    await document.fonts.load("12px 'Sarasa Mono SC'", 'ア、')
  })
  afterEach(() => { document.documentElement.style.removeProperty('--text-scale') })
  for (const scale of [1, 1.25, 2]) for (const width of [340, 640]) for (const open of [false, true])
    it(`${scale}x, ${width}px wide, command ${open ? 'shown' : 'folded'}`, async () => {
      document.documentElement.style.setProperty('--text-scale', String(scale))
      const reading = await renderAndMeasureUnit(messageUnitDef, row(), makeContractCtx({ width, isCollapsed: () => !open }), cut)
      expect(reading.inspected).toEqual(whole)
      expect(reading.dom).toBe(Math.round(reading.computed))
    })
  it.each([1, 1.25, 2])('an ordinary card has no red words on it (%sx)', async (scale) => {
    document.documentElement.style.setProperty('--text-scale', String(scale))
    const reading = await renderAndMeasureUnit(messageUnitDef, row({ name: 'Check the key', description: 'Says whether the key works.', command: 'echo ok', cwd: '/work' }),
      makeContractCtx({ width: 640, isCollapsed: () => false }), host => ({ ...cut(host), alerts: host.querySelectorAll('[role=alert]').length }))
    expect(reading.inspected).toEqual({ ...whole, alerts: 0 })
    expect(reading.dom).toBe(Math.round(reading.computed))
  })
  it.each([340, 640])('shows what follows a tab, a long run of spaces or a blank character in a command (%spx)', async (width) => {
    for (const gap of ['\t'.repeat(60), ' '.repeat(400), '\u2800'.repeat(60)]) {
      const reading = await renderAndMeasureUnit(messageUnitDef, row({ command: `echo a${gap}; echo tail` }), makeContractCtx({ width, isCollapsed: () => false }), host => {
        const pre = host.querySelector('[data-run-command]')!, lines = pre.querySelectorAll('[data-code-line] > span:last-child > div'), last = lines[lines.length - 1]!
        const box = last.getBoundingClientRect(), range = document.createRange(); range.selectNodeContents(last.lastChild!)
        const ink = range.getBoundingClientRect()
        return { ...cut(host), tail: last.textContent!.endsWith('; echo tail') || last.textContent!.endsWith('tail') ? 1 : 0, outside: Math.max(0, Math.round(ink.right - pre.getBoundingClientRect().right)), drawn: box.height > 0 ? 1 : 0 }
      })
      expect(reading.inspected).toEqual({ ...whole, tail: 1, outside: 0, drawn: 1 })
      expect(reading.dom).toBe(Math.round(reading.computed))
    }
  })
  /** The picture of the whole card, as it is before any scrolling. The harness takes the card down again, so a copy of
   * it sits for the picture. */
  const picture = async (width: number, changed: Partial<typeof request>) => {
    let copy!: HTMLElement
    const reading = await renderAndMeasureUnit(messageUnitDef, row(changed), makeContractCtx({ width, isCollapsed: () => false }), host => {
      copy = host.cloneNode(true) as HTMLElement
      const box = host.querySelector('[data-run-command]')?.parentElement, selection = getSelection()!
      if (box) selection.selectAllChildren(box)
      const copied = selection.toString(); selection.removeAllRanges()
      const marks = [...host.querySelectorAll('[data-hung-space]')]
      return { ...cut(host), copied: copied.includes('\u2423') ? 1 : 0, readOut: marks.filter(mark => mark.getAttribute('aria-hidden') !== 'true').length,
        // Every mark sits on its own line, none under another.
        fallen: marks.filter(mark => mark.getBoundingClientRect().bottom > mark.parentElement!.getBoundingClientRect().bottom + 1).length }
    })
    expect(reading.inspected, `${width}px`).toEqual({ ...whole, copied: 0, readOut: 0, fallen: 0 })
    document.body.append(copy)
    try { return await page.screenshot({ element: copy, save: false }) } finally { copy.remove() }
  }
  // Each pair does different things (the first deletes the whole client folder) and differs only in spaces.
  const { mono, sans } = DEFAULT_CONFIG.fonts
  const twins = [
    { at: 'command', font: `12px ${mono.join(', ')}`, pre: '', beside: [112], pair: ['rm -rf /home/me/projects/client/old-builds', 'rm -rf /home/me/projects/client/ old-builds'] },
    { at: 'command', font: `12px ${mono.join(', ')}`, pre: '', beside: [112], pair: ['bash /srv/tools/release/deploy-check.sh', 'bash /srv/tools/release/ deploy-check.sh'] },
    { at: 'command', font: `12px ${mono.join(', ')}`, pre: '', beside: [112], pair: ['rm -rf ./build-output', 'rm -rf ./build- output'] },
    { at: 'command', font: `12px ${mono.join(', ')}`, pre: '', beside: [112], pair: ['rm -rf /srv/projects/customer/archive/client\\ old-builds', 'rm -rf /srv/projects/customer/archive/client\\  old-builds'] },
    { at: 'command', font: `12px ${mono.join(', ')}`, pre: '', beside: [112], pair: ['rm -rf /srv/projects/customer/archive/client\\  old-builds', `rm -rf /srv/projects/customer/archive/client\\${' '.repeat(12)}old-builds`] },
    { at: 'cwd', font: `12px ${sans.join(', ')}`, pre: 'Runs in ', beside: [74, 58], pair: ['/home/me/projects/client-notes/drafts', '/home/me/projects/client- notes/drafts'] },
  ] as const
  it.each(twins)('never draws $pair.0 like $pair.1, at any width', async ({ at, font, pre, beside, pair }) => {
    // Card widths at which the two wrap into the same lines, but for the space no line shows. `beside`: what the box keeps
    // free next to the text, for the folder with and without the mark's own room. From 184px, the narrowest card there is:
    // a split pane is 220px at least, less 16px at each side and 4px for the scrollbar. A 320px phone has 296px.
    const lines = (text: string, room: number) => applySoftWraps(pre + text, measureSoftWrap(pre + text, room, font).softWrapOffsets).split('\n').map(line => line.trimEnd()).join('\n')
    const alike = Array.from({ length: 717 }, (_, index) => 184 + index).filter(width => beside.some(taken => lines(pair[0], width - taken) === lines(pair[1], width - taken)))
    expect(alike.length).toBeGreaterThan(0)
    expect(await picture(alike[0]!, { [at]: pair[0] }) === await picture(alike[0]!, { [at]: pair[0] }), 'one card, drawn twice').toBe(true)
    // Widths next to each other that wrap the same way differ in nothing but width: both ends of such a stretch are drawn.
    const wrapped = (width: number) => beside.map(taken => lines(pair[0], width - taken)).join('\n\n')
    const ends = alike.filter(width => [width - 1, width + 1].some(next => !alike.includes(next) || wrapped(next) !== wrapped(width)))
    const same: number[] = []
    for (const width of ends) if (await picture(width, { [at]: pair[0] }) === await picture(width, { [at]: pair[1] })) same.push(width)
    expect(same, 'widths at which both look the same').toEqual([])
  }, 60_000)
  it('draws every number of spaces before a line ends its own way', async () => {
    // With one space, bash ends the first command there and runs the second line by itself.
    const ends = ['', ' ', '  ', '   ', ' '.repeat(15)]
    for (const width of [184, 296, 340, 478, 600, 640, 896]) {
      const seen = new Set<string>()
      for (const end of ends) seen.add(await picture(width, { command: `true \\${end}\necho second` }))
      expect(seen.size, `${width}px`).toBe(ends.length)
    }
  })
  it.each([1, 1.25, 2])('keeps the height it is drawn with, for CJK punctuation next to quotes (%sx)', async (scale) => {
    document.documentElement.style.setProperty('--text-scale', String(scale))
    const text = '检查“演示密钥”，能用吗？“能”，就列出模型（“只读”）；“不能”，就说明原因。'.repeat(4), off: string[] = []
    for (let width = 184; width <= 640; width += 12) {
      const secrets = [{ ...request.secrets[0]!, credential: text }]
      const reading = await renderAndMeasureUnit(messageUnitDef, row({ name: text, description: text, secrets }), makeContractCtx({ width, isCollapsed: () => false }), cut)
      if (reading.dom !== Math.round(reading.computed)) off.push(`${width}px: ${reading.dom - reading.computed}`)
      expect(reading.inspected, `${width}px`).toEqual(whole)
    }
    expect(off).toEqual([])
  })
  it('breaks kana and CJK punctuation where it measured them, in the font the app gives it', async () => {
    const name = 'アプリの設定とログのバックアップデータをまとめてテストサーバーのフォルダへコピーするためのスクリプト'
    for (let width = 184; width <= 896; width += 8) {
      const reading = await renderAndMeasureUnit(messageUnitDef, row({ command: `echo ${name}/new-old_builds\necho ${name}、（${name}）/new- old_builds`, cwd: `/work/${name}` }), makeContractCtx({ width, isCollapsed: () => false }), cut)
      expect(reading.inspected, `${width}px`).toEqual(whole)
      expect(reading.dom, `${width}px`).toBe(Math.round(reading.computed))
    }
  })
  it.each([false, true])('names every entry the command takes, whole, while the command is folded (links: %s)', async (links) => {
    const names = ['Demo API', 'GitHub 发布流水线令牌', '阿里云对象存储访问密钥', 'Cloudflare DNS 管理令牌', 'Stripe 生产环境正式密钥', 'Token-'.repeat(20)]
    const secrets = names.map((credential, at) => ({ env: `KEY_${at}`, credential, credentialId: `c${at}`, field: 'API Key' }))
    const vault = window as unknown as { passwordVaultBeta?: unknown }
    if (links) vault.passwordVaultBeta = { invoke: async () => ({ ok: false }), subscribe: () => () => {} }
    try {
      // 184px is a split pane on a computer, where the text size is always 1; a phone's card is 296px at least.
      for (const scale of [1, 1.25, 2]) for (const width of scale === 1 ? [184, 296, 519, 896] : [296, 340, 519]) {
        document.documentElement.style.setProperty('--text-scale', String(scale))
        const reading = await renderAndMeasureUnit(messageUnitDef, row({ secrets }), makeContractCtx({ width, isCollapsed: () => true }), host => {
          // A name drawn past a box that clips it is a name nobody sees; the space a line wraps at has no ink.
          let unseen = 0, found = 0; const texts = document.createTreeWalker(host, NodeFilter.SHOW_TEXT)
          while (texts.nextNode()) {
            const text = texts.currentNode.textContent!
            if (!names.includes(text.replace(/\n/g, ''))) continue
            found++
            const range = document.createRange(); range.setStart(texts.currentNode, 0); range.setEnd(texts.currentNode, text.trimEnd().length)
            const ink = range.getBoundingClientRect()
            for (let box = texts.currentNode.parentElement; box && box !== host; box = box.parentElement) {
              const edge = box.getBoundingClientRect()
              if (getComputedStyle(box).overflowX !== 'visible' && (ink.right > edge.right + 1 || ink.bottom > edge.bottom + 1)) { unseen++; break }
            }
          }
          return { ...cut(host), unseen, found, links: host.querySelectorAll('button[title]').length }
        })
        expect(reading.inspected, `${scale}x ${width}px`).toEqual({ ...whole, unseen: 0, found: names.length, links: links ? names.length : 0 })
        expect(reading.dom, `${scale}x ${width}px`).toBe(Math.round(reading.computed))
      }
    } finally { delete vault.passwordVaultBeta }
  })
  it('marks a space only where a line broke at it', async () => {
    const reading = await renderAndMeasureUnit(messageUnitDef, row({ command: 'echo one two three', cwd: '/work/my notes' }), makeContractCtx({ width: 640, isCollapsed: () => false }), host => ({ marks: host.querySelectorAll('[data-hung-space]').length }))
    expect(reading.inspected).toEqual({ marks: 0 })
  })
  it('draws every code in the command red, also one that wraps', async () => {
    const reading = await renderAndMeasureUnit(messageUnitDef, row(), makeContractCtx({ width: 340, isCollapsed: () => false }), host => {
      const plain = [...host.querySelectorAll('[data-run-command] [data-code-line] > span:last-child > div')].flatMap(line => [...line.childNodes].filter(node => node.nodeType === 3).map(node => node.textContent!))
      return { plainCodes: plain.filter(text => /[‹›]|FF9E/.test(text)).length, red: host.querySelectorAll('[data-run-command] [data-code-escape]').length > 42 ? 1 : 0 }
    })
    expect(reading.inspected).toEqual({ plainCodes: 0, red: 1 })
  })
  it('keeps marks stacked in the name inside the name: the rows below it are not painted over', async () => {
    const reading = await renderAndMeasureUnit(messageUnitDef, row({ name: '\u0e01' + '\u0e38'.repeat(35) }), makeContractCtx({ width: 640, isCollapsed: () => false }), host => ({
      ...cut(host), clipped: getComputedStyle(host.querySelector('h3')!).overflowY === 'hidden' ? 1 : 0 }))
    expect(reading.inspected).toEqual({ ...whole, clipped: 1 })
    expect(reading.dom).toBe(Math.round(reading.computed))
  })
  it.each([[844, 1], [667, 2], [667, 4], [844, 8]])('keeps a running card whole in the room above the composer (%spx tall, %s saved entries)', async (height, entries) => {
    await page.viewport(390, height)
    const host = document.body.appendChild(document.createElement('div'))
    host.style.width = '366px'
    const secrets = Array.from({ length: entries }, (_, at) => ({ env: `KEY_${at}`, credential: `Entry ${at}`, credentialId: `c${at}`, field: 'API Key' }))
    const dispose = mountPasswordRequestCard(host, { ...request, secrets, name: 'Check the key', description: 'Says whether the key works.', command: Array.from({ length: 20 }, (_, at) => `echo ${at}`).join('\n'),
      requestId: 'r', origin: 'https://api.example.com', agent: 'a', sessionTitle: 'Task', sessionId: 's', deviceId: 'd', expiresAt: 0, running: true as const }, { translate: defaultChatTranslator, locale: () => 'en-US' })
    try {
      const card = host.querySelector<HTMLElement>('[data-password-run]')!
      await expect.poll(() => card.getBoundingClientRect().height).toBeLessThanOrEqual(height * 0.6 + 1)
      const box = card.querySelector('[data-run-command]')!.parentElement!, foot = card.querySelector('.gg-ask-foot')!.getBoundingClientRect()
      // What the box holds ends at its own edge when it scrolls, and at the end of its content when it does not.
      const drawn = getComputedStyle(box).overflowY === 'visible' ? box.getBoundingClientRect().top + box.scrollHeight : box.getBoundingClientRect().bottom
      expect(drawn).toBeLessThanOrEqual(foot.top)
      expect(card.scrollHeight - card.clientHeight).toBe(0)
    } finally { dispose(); host.remove() }
  })
})
