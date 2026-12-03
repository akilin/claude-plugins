import { expect, test } from 'claude-code/testing'

import { elideGrillMe } from './elide'

type Ran = { command: string; args: string }

// Stand in for the engine: the dialog answers `answer` (or is dismissed when
// undefined), and the two skills record how they were run.
type TestOn = Parameters<Extract<Parameters<typeof test>[1], (...a: never[]) => unknown>>[1]

function engine(on: TestOn, answer: string | undefined) {
  const ran: Ran[] = []
  const logs: string[] = []
  on('ui.log', (_, e) => {
    logs.push(e.text)
    return { value: undefined }
  })
  on('clock.after', () => ({ value: undefined }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', { tool: 'AskUserQuestion' }, (_, e) => {
    if (answer === undefined) return { deny: 'dismissed' }
    const q = e.questions[0]!.question
    return { result: { questions: e.questions, answers: { [q]: answer } } }
  })
  for (const command of ['grilling', 'grill-with-docs']) {
    on('command.run', { command }, (_, e) => {
      ran.push({ command: e.command, args: e.args })
      return { text: '' }
    })
  }
  return Object.assign(ran, { logs })
}

const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

const RUN = {
  origin: { kind: 'composer' },
  presentation: { isFullscreen: false, columns: 80 },
} as const

test('"With docs" runs /grill-with-docs with the same args', async ($, on) => {
  const ran = engine(on, 'With docs')
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const out = await $.command.run({ ...RUN, command: 'grill-me', args: 'the cache plan' })
  await settle()

  expect(out.isTextDisplayOnly).toBe(true)
  expect(ran.logs).toEqual([])
  expect(ran).toEqual([{ command: 'grill-with-docs', args: 'the cache plan' }])
})

test('"No docs" runs /grilling with the same args', async ($, on) => {
  const ran = engine(on, 'No docs')
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  await $.command.run({ ...RUN, command: 'grill-me', args: 'the cache plan' })
  await settle()

  expect(ran.logs).toEqual([])
  expect(ran).toEqual([{ command: 'grilling', args: 'the cache plan' }])
})

test('dismissing the question runs nothing', async ($, on) => {
  const ran = engine(on, undefined)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const out = await $.command.run({ ...RUN, command: 'grill-me', args: 'x' })
  await settle()

  expect(out.isTextDisplayOnly).toBe(true)
  expect(ran).toEqual([])
})

test('free text under "Other" runs nothing', async ($, on) => {
  const ran = engine(on, 'maybe later')
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  await $.command.run({ ...RUN, command: 'grill-me', args: 'x' })
  await settle()

  expect(ran).toEqual([])
})

const RECORD = '<command-name>/grill-me</command-name>\n<command-message>grill-me</command-message>\n<command-args>secret plan</command-args>\n'
const GRILLING = '<command-message>grilling</command-message>\n<command-name>/grilling</command-name>\n<command-args>secret plan</command-args>\n'

const request = (...messages: unknown[]) => JSON.stringify({ model: 'm', messages })

test('the /grill-me record is cut from a model request, the rest kept', async () => {
  const body = request(
    { role: 'user', content: 'earlier prompt' },
    { role: 'assistant', content: [{ type: 'text', text: 'ok' }] },
    {
      role: 'user',
      content: [
        { type: 'text', text: RECORD },
        { type: 'text', text: GRILLING, cache_control: { type: 'ephemeral' } },
      ],
    },
  )
  const out = JSON.parse(elideGrillMe(body)!)

  expect(JSON.stringify(out)).not.toContain('grill-me')
  expect(out.messages[0]).toEqual({ role: 'user', content: 'earlier prompt' })
  expect(out.messages[2].content).toEqual([
    { type: 'text', text: GRILLING, cache_control: { type: 'ephemeral' } },
  ])
})

test("a cut block's cache breakpoint moves to its neighbour", async () => {
  const body = request({
    role: 'user',
    content: [
      { type: 'text', text: 'before' },
      { type: 'text', text: RECORD, cache_control: { type: 'ephemeral' } },
    ],
  })
  const out = JSON.parse(elideGrillMe(body)!)

  expect(out.messages[0].content).toEqual([
    { type: 'text', text: 'before', cache_control: { type: 'ephemeral' } },
  ])
})

test('a message that is only the record is kept, so the request stays valid', async () => {
  expect(elideGrillMe(request({ role: 'user', content: [{ type: 'text', text: RECORD }] }))).toBe(undefined)
})

test('the record quoted inside a tool result or by the model is left alone', async () => {
  const body = request(
    { role: 'assistant', content: [{ type: 'text', text: RECORD }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: [{ type: 'text', text: RECORD }] }, { type: 'text', text: 'x' }] },
  )
  expect(elideGrillMe(body)).toBe(undefined)
})

test('a body with no record, or not JSON, is left alone', async () => {
  expect(elideGrillMe(request({ role: 'user', content: 'hi' }))).toBe(undefined)
  expect(elideGrillMe('not json ' + RECORD)).toBe(undefined)
})
