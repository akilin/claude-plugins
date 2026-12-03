import type { Register } from 'claude-code'

import { elideGrillMe } from './elide'

// /grill-me asks "docs or no docs?" in the terminal, then runs /grilling or
// /grill-with-docs with the same args, as if the person had typed it.
// The question, the answer and /grill-me itself stay out of the model's context:
// the command's output row is display-only, $.ui.ask is not a model tool call,
// and the http.fetch hook below cuts the /grill-me line from every model request.

const DOCS = 'With docs'
const PLAIN = 'No docs'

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

  // The engine records "/grill-me" itself as a row of the conversation, which
  // a mod can't refuse. Take it out of each model request on its way out instead:
  // the transcript keeps it, the model never reads it, and since every request is
  // cut the same way the prompt cache is unchanged. Bedrock signs the body, so a
  // rewrite there would no longer verify: left alone, the row goes out as recorded.
  on('http.fetch', async ($, e, next) => {
    const body = e.init?.body
    if (next.origin.plugin !== 'engine' || typeof body !== 'string' || /amazonaws\.com/.test(e.url)) {
      return next(e)
    }
    const elided = elideGrillMe(body)
    return next(elided === undefined ? e : { ...e, init: { ...e.init, body: elided } })
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'grill-me' }, async ($, e) => {
    let pick: string
    try {
      pick = await $.ui.ask('Grill with docs (GLOSSARY.md, ADRs)?', {
        header: 'Grill',
        // First is the default. The dialog always adds its own "Other" (free
        // text); a mod can't remove it, so anything typed there cancels.
        options: [DOCS, PLAIN],
      })
    } catch {
      // Esc, "Chat about this", or no one to ask (-p): do nothing.
      return { text: 'Cancelled.', isTextDisplayOnly: true }
    }

    const target = TARGET[pick]
    if (target === undefined) {
      // Free text typed under "Other": run nothing.
      return { text: 'Cancelled.', isTextDisplayOnly: true }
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
