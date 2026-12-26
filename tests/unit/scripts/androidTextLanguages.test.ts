// Android picks res/values for every language that has no folder of its own, so that one is English and values-zh Chinese.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const app = path.resolve(__dirname, '../../../apps/mobile/android/app')
const strings = (folder: string) => Object.fromEntries(
  [...readFileSync(path.join(app, `src/main/res/${folder}/strings.xml`), 'utf8').matchAll(/<string name="(\w+)">([\s\S]*?)<\/string>/g)].map(([, name, text]) => [name!, text!]))
const HAN = /\p{Script=Han}/u
/** Identifiers, the same in every language. */
const NOT_TEXT = ['package_name', 'custom_url_scheme']

describe('Android texts', () => {
  const [base, chinese] = [strings('values'), strings('values-zh')]

  it('are English by default and all have a Chinese version', () => {
    expect(Object.entries(base).filter(([, text]) => HAN.test(text))).toEqual([])
    expect(Object.keys(chinese).sort()).toEqual(Object.keys(base).filter(name => !NOT_TEXT.includes(name)).sort())
    // A text without words (the list separator) is punctuation, which Chinese writes without a Han character.
    expect(Object.entries(chinese).filter(([name, text]) => /[A-Za-z]/.test(base[name]!) && !HAN.test(text))).toEqual([])
  })

  it('keep the same placeholders in both languages', () => {
    const slots = (text: string) => text.match(/%\d\$[ds]/g) ?? []
    for (const name of Object.keys(chinese)) expect(slots(base[name]!), name).toEqual(slots(chinese[name]!))
  })

  it('word the ongoing notification from these', () => {
    for (const source of ['OngoingNotificationPolicy', 'GuguOngoingNotification']) {
      expect(readFileSync(path.join(app, `src/main/java/app/gugu/chat/${source}.java`), 'utf8')).not.toMatch(HAN)
    }
  })
})
