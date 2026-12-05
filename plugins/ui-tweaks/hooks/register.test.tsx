import type { RenderPropsOf } from 'claude-code'
import { expect, test, type Engine, type TestBody } from 'claude-code/testing'

type On = Parameters<TestBody>[1]

// Mounts the turn's closing line through the plugin, the engine beneath
// drawing `<word> for <durationMs>ms` from the props it receives.
const mountTurnDuration = ($: Engine, on: On, props: Partial<RenderPropsOf['TurnDuration']> = {}) => {
  on('ui.render', { component: 'TurnDuration' }, ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>{`${e.props.word} for ${e.props.durationMs}ms`}</Text>
  })
  return $.ui.mount({
    plugin: 'ui-tweaks',
    surface: 'terminal',
    component: 'TurnDuration',
    props: { word: 'Baked', durationMs: 240000, ...props },
    viewport: { columns: 80, rows: 24 },
  })
}

test('the turn line says Worked instead of the random word', async ($, on) => {
  const ui = await mountTurnDuration($, on)
  expect(await ui.find({ type: 'Text', text: 'Worked for 240000ms' })).toBeDefined()
  await ui.unmount()
})

test('the duration is left as the engine measured it', async ($, on) => {
  const ui = await mountTurnDuration($, on, { word: 'Sautéed', durationMs: 3000 })
  expect(await ui.find({ type: 'Text', text: 'Worked for 3000ms' })).toBeDefined()
  await ui.unmount()
})
