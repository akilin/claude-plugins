#!/usr/bin/env bash
# Prints what the installed Claude Code has, as the markdown sections state.md
# keeps, one item per line so two snapshots `diff` cleanly:
#
#   - built-in tools, and components a mod can draw (`ui.render`), from the
#     type declarations Claude Code writes beside a mod it loads
#   - slash commands and skills that ship with Claude Code (the engine's own
#     and builtin plugins'), from a probe mod's `command.describe` hook
#   - settings in /config, from its `config.describe` hook
#   - builtin plugins, from `claude plugin list`
#
# Tools, commands and settings often ship without a release-note entry naming
# them, so this is the reliable way to spot new ones.
#
# How: starts `claude` in a pseudo-terminal with the probe mod loaded, waits
# for the declarations and the command list, types `/config` and Enter so the
# settings menu lists its rows, then Esc, and quits. No prompt reaches the
# model. Must run from a folder Claude Code trusts (the repo root does).
#
# Usage: snapshot.sh    prints the sections, then `types: <dir>` (for reading doc comments)
#        CLAUDE_BIN=~/.local/share/claude/versions/<version> snapshot.sh
#                       snapshots an older build still on disk instead
set -euo pipefail

claude=${CLAUDE_BIN:-claude}
export DISABLE_AUTOUPDATER=1 # an older CLAUDE_BIN must not update itself mid-probe
version=$("$claude" --version | awk '{print $1}')
dir=$(mktemp -d)
out="$dir/probe.json"
mkdir -p "$dir/.claude-plugin" "$dir/hooks"
echo '{"name":"release-probe","version":"0.0.0"}' > "$dir/.claude-plugin/plugin.json"
echo '{"modules":["./register.ts"]}' > "$dir/hooks/hooks.json"
# The engine runs these hooks concurrently, so the writes are chained one
# after another: overlapping writes leave the file half-written. `$` must be
# spelled out at each call site (the engine refuses a module passing it to a
# helper), hence the write repeated in both hooks.
cat > "$dir/hooks/register.ts" <<EOF
const commands: Record<string, unknown> = {}
const config: Record<string, unknown> = {}
let writes: Promise<unknown> = Promise.resolve()
export const register = (on: any) => {
  on('command.describe', async (\$: any, e: any, next: any) => {
    commands[e.command] = { provider: e.provider, hidden: e.isHidden }
    writes = writes.then(() => \$.fs.write('$out', JSON.stringify({ commands, config }))).catch(() => {})
    return next(e)
  })
  on('config.describe', async (\$: any, e: any, next: any) => {
    config[e.key] = { label: e.label, provider: e.provider, hidden: e.isHidden }
    writes = writes.then(() => \$.fs.write('$out', JSON.stringify({ commands, config }))).catch(() => {})
    return next(e)
  })
}
EOF
types="$dir/.claude-plugin/types"
api="$types/claude-code/index.d.ts"
tools="$types/claude-code-tools/index.d.ts"

# The probe's terminal input is a fifo we hold open and type into. setsid gives
# it a process group of its own, so one kill ends all of it.
mkfifo "$dir/in"
setsid script -qc "'$claude' --plugin-dir '$dir'" /dev/null < "$dir/in" >/dev/null 2>&1 &
probe=$!
exec 3> "$dir/in"
trap 'exec 3>&-; kill -- -"$probe" 2>/dev/null || true' EXIT

count() { # 0 while the file is missing, empty or mid-write
  local n; n=$(jq "$1 | length" "$out" 2>/dev/null) || n=0
  echo "${n:-0}"
}
wait_for() { # wait_for <seconds> <test command...>
  local n=$(( $1 * 2 )); shift
  for _ in $(seq "$n"); do "$@" && return 0; sleep 0.5; done
  return 1
}
ready() { [[ -f "$api" && -f "$tools" ]] && head -1 "$api" | grep -qF "$version" && (( $(count .commands) > 0 )); }
settled() { # the count under $1 is nonzero and stopped growing
  local a; a=$(count "$1"); sleep 1; (( a > 0 && a == $(count "$1") ))
}

wait_for 90 ready || { echo "snapshot.sh: claude $version did not load the probe within 90s (is this folder trusted?)" >&2; exit 1; }
wait_for 10 settled .commands || true
sleep 1
printf '/config' >&3; sleep 1; printf '\r' >&3
wait_for 20 settled .config || echo "snapshot.sh: /config listed no settings; the Settings section is empty" >&2
printf '\033' >&3; sleep 0.5

echo "## Built-in tools"
awk '/^  interface BuiltinToolInputs/{f=1} /^  interface BuiltinToolResults/{f=0} f' "$tools" \
  | grep -oE '^    [A-Za-z_]+\??:' | tr -d ' :?' | sort -fu | sed 's/^/- /'
echo
echo "## Render components"
grep -oE "export type RenderComponent = [^;]*" "$api" | grep -oE "'[A-Za-z]+'" | tr -d "'" | sort -fu | sed 's/^/- /'
echo
echo "## Slash commands and skills"
# Only what ships with Claude Code: the engine's own and builtin plugins'.
jq -r '.commands | to_entries[]
  | select(.value.provider.plugin == "engine" or (.value.provider.plugin // "" | endswith("@builtin")))
  | "- /\(.key)"
    + (if .value.provider.plugin == "engine" then "" else " (\(.value.provider.plugin))" end)
    + (if .value.hidden then " (hidden)" else "" end)' "$out" | sort -f
echo
echo "## Settings in /config"
jq -r '.config | to_entries[]
  | "- \(.key): \(.value.label)"
    + (if .value.provider.plugin == "engine" then "" else " (\(.value.provider.plugin))" end)
    + (if .value.hidden then " (hidden)" else "" end)' "$out" | sort -f
echo
echo "## Builtin plugins"
"$claude" plugin list --json | jq -r '.[] | select(.id | endswith("@builtin")) | "- \(.id): \(.summary // "")"' | sort
echo "types: $types (written by $version)"
