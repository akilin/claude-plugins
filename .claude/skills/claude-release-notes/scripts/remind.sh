#!/usr/bin/env bash
# SessionStart hook: when the installed Claude Code is newer than the last
# reviewed version in state.md, shows the user a one-line reminder. Silent
# otherwise, and on any error.
state="$(dirname "$0")/../state.md"
last=$(sed -n 's/^Last reviewed version: *\([0-9.]*\).*/\1/p' "$state" 2>/dev/null)
now=$(claude --version 2>/dev/null | awk '{print $1}')
[[ -n "$last" && -n "$now" && "$last" != "$now" ]] || exit 0
[[ $(printf '%s\n%s\n' "$last" "$now" | sort -V | tail -1) == "$now" ]] || exit 0
printf '{"systemMessage":"Claude Code %s is installed; release notes last reviewed at %s. Run /claude-release-notes to review."}\n' "$now" "$last"
