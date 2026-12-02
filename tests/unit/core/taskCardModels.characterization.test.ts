import { expect, it } from 'vitest'
import { parseComposerCard } from '../../../packages/core/src/shared/ui/taskCardModels'

const common = { v: 1, text: 'Fixture', deviceId: 'device', machineLabel: '' }
const task = { ...common, type: 'task', agentUserId: 'agent', agentName: 'Agent', sessionId: 'session', projectId: 'project' }
const schedule = { ...common, type: 'schedule', automationId: 'automation', scheduleLabel: 'Every day' }
const question = {
  ...common, type: 'question', options: ['Yes', 'No'],
  ownerUserId: 'owner', questionId: 'question', sessionId: 'session', projectId: 'project',
}

const parse = (value: Record<string, unknown>) => parseComposerCard(JSON.stringify(value))

it('rejects missing, malformed, or unsupported cards and preserves the basic valid shapes', () => {
  for (const invalid of [undefined, null, '', '}', '1', 'null', '[]']) expect(parseComposerCard(invalid)).toBeNull()
  for (const invalid of [
    { ...task, v: 2 }, { ...task, deviceId: '' }, { ...task, machineLabel: 7 },
    { ...task, type: 'other' }, { ...task, agentName: '' }, { ...schedule, automationId: '' },
    { ...question, options: ['Yes', 3] }, { ...question, ownerUserId: '' },
  ]) expect(parse(invalid)).toBeNull()
  expect(parse(task)).toEqual(task)
  expect(parse(schedule)).toEqual(schedule)
  expect(parse(question)).toEqual(question)
})

it('keeps accepted attachment metadata and rejects a task card with malformed attachments', () => {
  const attachment = { itemId: 'item', version: 1, name: 'fixture.png', mimeType: 'image/png', sizeBytes: 0,
    imageDimensions: { width: 20, height: 30 } }
  const input = { ...attachment, path: '/fixture', workspacePath: '.gugu/attachments/fixture.png',
    requiredPlacement: { chatId: 'dm', sha256: 'a'.repeat(64) } }
  expect(parse({ ...task, files: [input] })).toEqual({ ...task, files: [attachment] })
  expect(parse({ ...task, files: [] })).toEqual({ ...task, files: [] })
  expect(parse({ ...task, files: null })).toBeNull()
  expect(parse({ ...task, files: [{ ...input, version: 0 }] })).toBeNull()
})

const questions = [{
  question: 'Choose', multiSelect: false,
  options: [{ optionId: 'yes', name: 'Yes' }, { optionId: 'no', name: 'No' }],
}]
const settled = { state: 'answered', at: 'now', answers: [{ selected: ['yes'] }] }

it('preserves well-formed questions but removes a settlement that belongs to different options', () => {
  expect(parse({ ...question, questions, settled })).toEqual({ ...question, questions, settled })
  expect(parse({ ...question, questions, settled: { ...settled, answers: [{ selected: ['other'] }] } }))
    .toEqual({ ...question, questions })
  expect(parse({ ...question, questions, settled: { state: 'withdrawn', at: 'now' } }))
    .toEqual({ ...question, questions, settled: { state: 'withdrawn', at: 'now' } })
  expect(parse({ ...question, questions, settled: { ...settled, state: 'withdrawn' } }))
    .toEqual({ ...question, questions })
})

it('strips malformed optional questions while retaining a structurally valid legacy answer', () => {
  const duplicate = [{ ...questions[0], options: [{ optionId: 'same', name: 'One' }, { optionId: 'same', name: 'Two' }] }]
  expect(parse({ ...question, questions: duplicate, settled })).toEqual({ ...question, settled })
  expect(parse({ ...question, questions: [], settled: { ...settled, answers: [] } })).toEqual(question)
})
