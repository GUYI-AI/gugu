import assert from 'node:assert/strict'

/**
 * The WHATWG Encoding Standard's encodings beyond UTF-8: all TextDecoder accepts, so all the charset converters Node
 * ever opens. scripts/build/mobile-runtime-icu.mts ships the ICU converters these resolve to and drops the rest.
 */
export const WHATWG_ENCODINGS = ['ibm866', 'iso-8859-2', 'iso-8859-3', 'iso-8859-4', 'iso-8859-5', 'iso-8859-6', 'iso-8859-7',
  'iso-8859-8', 'iso-8859-8-i', 'iso-8859-10', 'iso-8859-13', 'iso-8859-14', 'iso-8859-15', 'iso-8859-16', 'koi8-r', 'koi8-u',
  'macintosh', 'windows-874', 'windows-1250', 'windows-1251', 'windows-1252', 'windows-1253', 'windows-1254', 'windows-1255',
  'windows-1256', 'windows-1257', 'windows-1258', 'x-mac-cyrillic', 'gbk', 'gb18030', 'big5', 'euc-jp', 'iso-2022-jp',
  'shift_jis', 'euc-kr', 'utf-16be', 'utf-16le']

// One non-ASCII character per multi-byte encoding, so decoding has to open its table.
const SAMPLES = {
  gbk: [[0xc4, 0xe3], '你'], gb18030: [[0xc4, 0xe3], '你'], big5: [[0xa7, 0x41], '你'], 'euc-jp': [[0xa4, 0xa2], 'あ'],
  'iso-2022-jp': [[0x1b, 0x24, 0x42, 0x24, 0x22, 0x1b, 0x28, 0x42], 'あ'], shift_jis: [[0x82, 0xa0], 'あ'], 'euc-kr': [[0xb0, 0xa1], '가'],
  'utf-16be': [[0x4f, 0x60], '你'], 'utf-16le': [[0x60, 0x4f], '你'],
}

/** Every WHATWG encoding decodes with the packaged ICU data; a single-byte one decodes 0xE9 to a real character. */
export function checkPhoneEncodings() {
  return WHATWG_ENCODINGS.map((encoding) => {
    const [bytes, expected] = SAMPLES[encoding] ?? [[0xe9]]
    const text = new TextDecoder(encoding, { fatal: true }).decode(new Uint8Array(bytes))
    if (expected) assert.equal(text, expected, `${encoding}: decoded text`)
    else assert.equal(text.length, 1, `${encoding}: one character`)
    return encoding
  })
}

/** Run with the packaged Android Node, not the WebView's independent Intl implementation. */
export function checkPhoneIntl() {
  return [
    { locale: 'en-US', weekday: 'Thursday', ordered: ['ä', 'z'], text: 'hello world', words: ['hello', 'world'] },
    { locale: 'zh-CN', weekday: '星期四', ordered: ['李', '张'], text: '你好世界', words: ['你好', '世界'] },
    { locale: 'ja-JP', weekday: '木曜日', ordered: ['は', 'ば', 'ぱ'], text: '私は猫です', words: ['私', 'は', '猫', 'です'] },
  ].map(({ locale, weekday, ordered, text, words }) => {
    for (const type of [Intl.DateTimeFormat, Intl.NumberFormat, Intl.Collator, Intl.Segmenter]) {
      assert.deepEqual(type.supportedLocalesOf([locale], { localeMatcher: 'lookup' }), [locale], `${type.name}: ${locale}`)
    }
    const date = new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' }).format(new Date('2020-01-02T12:00:00Z'))
    assert.equal(date, weekday, `${locale}: localized date`)
    const number = new Intl.NumberFormat(locale).format(12345.6)
    assert.equal(number, '12,345.6', `${locale}: decimal/grouping data`)
    const collator = new Intl.Collator(locale)
    assert.equal(collator.resolvedOptions().locale.split('-')[0], locale.split('-')[0], `${locale}: collation fallback`)
    assert.deepEqual([...ordered].reverse().sort(collator.compare), ordered, `${locale}: collation data`)
    const segments = [...new Intl.Segmenter(locale, { granularity: 'word' }).segment(text)].filter((part) => part.isWordLike).map((part) => part.segment)
    assert.deepEqual(segments, words, `${locale}: word dictionary`)
    const graphemes = [...new Intl.Segmenter(locale, { granularity: 'grapheme' }).segment('👨‍👩‍👧‍👦a')].map((part) => part.segment)
    assert.deepEqual(graphemes, ['👨‍👩‍👧‍👦', 'a'], `${locale}: Unicode grapheme data`)
    return { locale, date, number, ordered, segments, graphemes }
  })
}
