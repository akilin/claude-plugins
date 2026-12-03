import { describe, expect, test } from 'claude-code/testing'

import { elideGrillMe, isGrillMeRecord } from './elide'

type Ran = { command: string; args: string }

// Stand in for the engine: the dialog answers `answer` (or is dismissed when
// undefined), and the two skills record how they were run.
type TestOn = Parameters<Extract<Parameters<typeof test>[1], (...a: never[]) => unknown>>[1]

function engine(on: TestOn, answer: string | undefined) {
  const ran: Ran[] = []
  const logs: string[] = []
  const offered: string[][] = []
  on('ui.log', (_, e) => {
    logs.push(e.text)
    return { value: undefined }
  })
  on('clock.after', () => ({ value: undefined }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', { tool: 'AskUserQuestion' }, (_, e) => {
    offered.push(e.questions[0]!.options.map(o => o.label))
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
  return Object.assign(ran, { logs, offered })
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

test('"With docs" is offered first, so it is the default', async ($, on) => {
  const ran = engine(on, 'maybe later')
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  await $.command.run({ ...RUN, command: 'grill-me', args: 'x' })

  expect(ran.offered).toEqual([['With docs', 'No docs']])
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

const MULTILINE = 'Plan:\n\n- step one\n\n\n  indented line\n\t<tag> & "quotes"\n\nend\n'

test('multi-line args with blank lines reach the skill unchanged', async ($, on) => {
  const ran = engine(on, 'No docs')
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  await $.command.run({ ...RUN, command: 'grill-me', args: MULTILINE })
  await settle()

  expect(ran).toEqual([{ command: 'grilling', args: MULTILINE }])
})

test('a multi-line /grill-me record is cut whole, the multi-line skill row kept', async () => {
  const record = `<command-name>/grill-me</command-name>\n<command-message>grill-me</command-message>\n<command-args>${MULTILINE}</command-args>\n`
  const skill = `<command-message>grilling</command-message>\n<command-name>/grilling</command-name>\n<command-args>${MULTILINE}</command-args>\n`
  const out = JSON.parse(
    elideGrillMe(request({ role: 'user', content: [{ type: 'text', text: record }, { type: 'text', text: skill }] }))!,
  )

  expect(out.messages[0].content).toEqual([{ type: 'text', text: skill }])
})

describe('what counts as the /grill-me record', () => {
  const tags = (args: string) => ({
    name: '<command-name>/grill-me</command-name>',
    message: '<command-message>grill-me</command-message>',
    args: `<command-args>${args}</command-args>`,
  })

  test('the format Claude Code writes today, blank lines in the args', async () => {
    const t = tags('a\n\n\nb\n')
    expect(isGrillMeRecord(`${t.name}\n            ${t.message}\n            ${t.args}`)).toBe(true)
  })

  test('the tags in any order, with CRLF and blank lines between them', async () => {
    const t = tags('x\r\n\r\ny')
    expect(isGrillMeRecord(`\r\n${t.message}\r\n\r\n${t.args}\r\n${t.name}\r\n`)).toBe(true)
    expect(isGrillMeRecord(`${t.args}\n\n${t.name}\n\n${t.message}`)).toBe(true)
  })

  test('args holding tag-like text, even another record', async () => {
    const inner = `${tags('').name} </command-args> <command-message>z</command-message>`
    expect(isGrillMeRecord(`${tags(inner).name}\n${tags(inner).message}\n${tags(inner).args}`)).toBe(true)
  })

  test('empty args, or no args tag at all', async () => {
    expect(isGrillMeRecord(`${tags('').name}${tags('').message}${tags('').args}`)).toBe(true)
    expect(isGrillMeRecord(`${tags('').name}\n${tags('').message}`)).toBe(true)
  })

  test('your own prose that mentions the tag is not the record', async () => {
    const t = tags('p')
    expect(isGrillMeRecord(`why does ${t.name} show up?`)).toBe(false)
    expect(isGrillMeRecord(`${t.name}\n${t.message}\n${t.args}\nand a question after it`)).toBe(false)
  })

  test("another command's record is not it", async () => {
    expect(isGrillMeRecord('<command-name>/grilling</command-name>\n<command-message>grilling</command-message>\n<command-args>p</command-args>')).toBe(false)
  })
})
