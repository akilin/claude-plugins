import type { Register } from 'claude-code'

// /grill-me asks "docs or no docs?" in the terminal, then runs /grilling or
// /grill-with-docs with the same args, as if the person had typed it.
// The question, the answer and /grill-me itself stay out of the model's context:
// the command's own row is display-only and $.ui.ask is not a model tool call.

const PLAIN = 'No docs'
const DOCS = 'With docs'

const TARGET: Record<string, string> = {
  [PLAIN]: 'grilling',
  [DOCS]: 'grill-with-docs',
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'grill-me',
      description: 'Grill a plan: pick /grilling or /grill-with-docs',
      argumentHint: '<plan>',
    })
    return next(e)
  })

  // The engine records "/grill-me" itself as a row the next request carries.
  // A row can't be refused, but its content can be emptied before it is stored.
  on('session.append', { door: 'command' }, async ($, e, next) => {
    const isGrillMe = e.message.content.some(
      block =>
        block.type === 'text' &&
        typeof block.text === 'string' &&
        block.text.includes('<command-name>/grill-me</command-name>'),
    )
    return next(isGrillMe ? { ...e, message: { ...e.message, content: [] } } : e)
  })

  on('command.run', { command: 'grill-me' }, async ($, e) => {
    let pick: string
    try {
      pick = await $.ui.ask('Grill with docs (GLOSSARY.md, ADRs)?', {
        header: 'Grill',
        options: [PLAIN, DOCS],
      })
    } catch {
      // Esc, "Chat about this", or no one to ask (-p): do nothing.
      return { text: 'Cancelled.', isTextDisplayOnly: true }
    }

    const target = TARGET[pick]
    if (target === undefined) {
      // Free text typed under "Other": not one of ours, so run nothing.
      return { text: `Cancelled: "${pick}" is not an option.`, isTextDisplayOnly: true }
    }

    // The engine refuses $.command.run from inside a command.run hook (it would
    // wait on the slot this hook holds), so start it from a timer once we return;
    // it is then queued and runs as soon as the session is idle.
    $.clock.after(0, () => {
      $.command.run({ command: target, args: e.args }).catch((err: unknown) => {
        const why = err instanceof Error ? err.message : String(err)
        $.ui.log(`grill-me: /${target} failed to run: ${why}`)
      })
    })

    return { text: `→ /${target}`, isTextDisplayOnly: true }
  })
}
