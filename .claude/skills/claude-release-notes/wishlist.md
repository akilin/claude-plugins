# Wishlist

Things to do in these plugins once Claude Code makes them possible. A release review checks every new version against this list. Remove an item once it's done.

- **Skill calls as bubbles** (prompt-bubbles): a skill started with `/name args` is drawn as a full-width white line, not in a bubble like the user's own prompts. Wanted: draw it as a right-aligned bubble too. Look for a render component, prop or `origin.kind` that marks a slash-command/skill invocation row in the transcript, or a change to how those rows are drawn.
