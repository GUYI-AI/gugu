import { expect, it } from 'vitest'
import '@/i18n/registerMessagingCatalog'
import { getLocaleSnapshot, i18n } from '@/i18n'
import { groupBotInstructions } from '@/lib/groups/groupBots'
import { translateSessionMessage } from '@/session/renderer/localization/locale-store'

// A name, a title or an excerpt is anybody's text: a sentence holds it as it was written.
const written = `$t(common ${'字'.repeat(400)}`
const messaging = i18n.getFixedT(getLocaleSnapshot().resolvedLocale, 'messaging')
/** The sentence with a plain word in it, the word then changed for what was written. */
const expected = (sentence: (name: string) => string) => sentence('WORD').split('WORD').join(written)

it.each<[string, (name: string) => string]>([
  ['a sentence of the app', name => messaging('composerExpressions.add', { name })],
  ['a sentence that sets its own options', name => groupBotInstructions(messaging, { name, origin: null }, 'key')],
  ['a sentence of a conversation', name => translateSessionMessage('integrations.connectHint', { name })],
])('%s shows what is filled in as it was written', (_which, sentence) => {
  expect(expected(sentence)).toContain(written)
  expect(sentence(written)).toBe(expected(sentence))
})
