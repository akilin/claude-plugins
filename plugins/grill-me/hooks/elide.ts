// Removes the /grill-me command's own record from a model request body, so the
// model never reads it. Claude Code always records a slash command's line as a
// user text block (`<command-name>/grill-me</command-name> ...`), and a mod can't
// refuse that row; it can only change the request on its way out.

export const MARK = '<command-name>/grill-me</command-name>'

type Block = { type?: unknown; text?: unknown; cache_control?: unknown }
type Message = { role?: unknown; content?: unknown }

const isGrillMeBlock = (block: Block) =>
  block.type === 'text' && typeof block.text === 'string' && block.text.trimStart().startsWith(MARK)

/**
 * The body with every top-level user text block that is a /grill-me record
 * removed, or undefined when there is nothing to change (not JSON, no messages,
 * no such block). A block is kept when removing it would leave its message
 * empty, which the API refuses; a removed block's cache breakpoint moves to its
 * neighbour so caching is unchanged.
 */
export function elideGrillMe(body: string): string | undefined {
  if (!body.includes(MARK)) return undefined
  let parsed: { messages?: unknown }
  try {
    parsed = JSON.parse(body)
  } catch {
    return undefined
  }
  if (!Array.isArray(parsed.messages)) return undefined

  let changed = false
  const messages = (parsed.messages as Message[]).map(message => {
    if (message.role !== 'user' || !Array.isArray(message.content)) return message
    const blocks = message.content as Block[]
    if (!blocks.some(isGrillMeBlock)) return message

    const kept: Block[] = []
    let pendingCache: unknown
    for (const block of blocks) {
      if (isGrillMeBlock(block)) {
        if (block.cache_control !== undefined) {
          const last = kept[kept.length - 1]
          if (last) kept[kept.length - 1] = { ...last, cache_control: block.cache_control }
          else pendingCache = block.cache_control
        }
        continue
      }
      if (pendingCache !== undefined && block.cache_control === undefined) {
        kept.push({ ...block, cache_control: pendingCache })
        pendingCache = undefined
      } else {
        kept.push(block)
      }
    }
    if (kept.length === 0) return message
    changed = true
    return { ...message, content: kept }
  })

  return changed ? JSON.stringify({ ...parsed, messages }) : undefined
}
