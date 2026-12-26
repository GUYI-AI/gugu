import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PHONE_GUIDE_RULE, phoneGuideTool } from './phone-guides.mjs'

const read = async (args) => (await phoneGuideTool().execute('call', args)).content[0].text

test('guide_read answers as the desktop tool does: the list, one guide in full, and an unknown topic refused', async () => {
  const list = JSON.parse(await read({}))
  assert.deepEqual(list.map((guide) => Object.keys(guide)), list.map(() => ['topic', 'about']))
  for (const { topic } of list) assert.ok((await read({ topic })).length > 1000, topic)
  await assert.rejects(read({ topic: 'nothing' }), /no guide named nothing; guide_read without a topic lists them/)
})

test('the standing sentence names the tool and a topic that exists', async () => {
  const [, tool, topic] = PHONE_GUIDE_RULE.match(/call (\w+) with topic (\w+)/)
  assert.equal(tool, phoneGuideTool().name)
  assert.match(await read({ topic }), /html-render/)
})

test('the tool says what each guide is for: a model picks a tool by its own line', async () => {
  for (const { topic, about } of JSON.parse(await read({}))) assert.ok(phoneGuideTool().description.includes(`${topic}: ${about}`), topic)
})
