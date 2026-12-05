import type { Register } from 'claude-code'

// The word the line that closes a turn uses in place of the engine's random
// pick (Baked, Brewed, Churned, ...): `Worked for 4m 2s`.
export const TURN_WORD = 'Worked'

export const register: Register = on => {
  on('ui.render', { component: 'TurnDuration' }, ($, e, next) => next({ ...e, props: { ...e.props, word: TURN_WORD } }))
}
