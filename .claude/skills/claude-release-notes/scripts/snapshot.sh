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
#   - the starting context: what the model is given at the start of a session
#     with this user's settings (tools sent up front, deferred tools, agent
#     types, skills, MCP server instructions, prompt headings, rough size),
#     from the first model request, which the probe catches and refuses
#
# Tools, commands and settings often ship without a release-note entry naming
# them, so this is the reliable way to spot new ones. The starting context
# shows what gets past the user's denials and disabled plugins and skills.
#
# How: starts `claude` in a pseudo-terminal with the probe mod loaded, waits
# for the declarations and the command list, then sends one prompt: the probe's
# `http.fetch` hook saves the request body and refuses every model request, so
# nothing reaches the model. Then it types `/config` and Enter so the settings
# menu lists its rows, then Esc. It quits and deletes that session's transcript.
# Must run from a folder Claude Code trusts (the repo root does). It loads only
# the user's settings (`--setting-sources user`): this repo's own settings turn
# on plugins the user keeps off elsewhere, such as plugin-authoring, and would
# skew the snapshot. The folder's project skills, agents and CLAUDE.md still
# count toward the starting context.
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
req="$dir/request.json"
servers="$dir/servers.json"
prompt="release-probe: starting context"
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
  // MCP servers connect after start; their tools and instructions are in the
  // request only once connected, so the script waits until none is pending.
  on('session.start', async (\$: any, e: any, next: any) => {
    const done = await next(e)
    const { value } = await \$.state.get({ plugin: 'engine', key: 'servers' })
    await \$.fs.write('$servers', JSON.stringify(value ?? []))
    return done
  })
  on('state.set', { plugin: 'engine', key: 'servers' }, async (\$: any, e: any, next: any) => {
    await \$.fs.write('$servers', JSON.stringify(e.value ?? []))
    return next(e)
  })
  // Every model request the engine sends is refused, so the probe costs
  // nothing. Of those carrying the probe's prompt, the one with the most tools
  // is the main loop's (others, such as the session title's, have none).
  let most = 0
  on('http.fetch', async (\$: any, e: any, next: any) => {
    if (next.origin.plugin !== 'engine' || !/\/v1\/messages/.test(e.url)) return next(e)
    const body = e.init?.body
    if (typeof body === 'string' && body.includes('$prompt')) {
      const n = JSON.parse(body).tools?.length ?? 0
      if (n > most) {
        most = n
        await \$.fs.write('$req', body)
      }
    }
    return { deny: 'release probe: not sent' }
  }).catch(() => ({ deny: 'release probe: not sent' }))
}
EOF
types="$dir/.claude-plugin/types"
api="$types/claude-code/index.d.ts"
tools="$types/claude-code-tools/index.d.ts"

# The probe's terminal input is a fifo we hold open and type into. setsid gives
# it a process group of its own, so one kill ends all of it.
mkfifo "$dir/in"
setsid script -qc "'$claude' --setting-sources user --plugin-dir '$dir'" /dev/null < "$dir/in" >/dev/null 2>&1 &
probe=$!
exec 3> "$dir/in"
cleanup() {
  exec 3>&-; kill -- -"$probe" 2>/dev/null || true
  # The probe's prompt made a session; delete its transcript so it doesn't
  # show in /resume. Only a file named by the request's session id is touched.
  local sid
  sid=$(jq -r '.metadata.user_id | fromjson | .session_id' "$req" 2>/dev/null) || return 0
  [[ $sid =~ ^[0-9a-f-]{36}$ ]] || return 0
  sleep 1
  find "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects" -maxdepth 2 -name "$sid.jsonl" -type f -delete 2>/dev/null || true
}
trap cleanup EXIT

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
# The prompt goes first, at the bare prompt box: typed after /config it would
# land in the settings search, and its Enter could toggle a setting.
mcp_settled() { jq -e 'all(.[]; .state != "pending")' "$servers" >/dev/null 2>&1; }
wait_for 30 mcp_settled || echo "snapshot.sh: MCP servers still connecting after 30s; the starting context may lack their tools" >&2
printf '%s' "$prompt" >&3; sleep 1; printf '\r' >&3
wait_for 30 test -s "$req" || echo "snapshot.sh: no model request caught; the Starting context section is empty" >&2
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
echo
echo "## Starting context"
if [[ -s "$req" ]]; then
  # Every block of text the model is given before the prompt: the system
  # prompt (less the billing header), then the messages' text (less the prompt).
  # `## ` headings count in the system prompt and the reminders on the user's
  # message; the system-role message's `## ` lines are MCP servers, listed below.
  jq -r --arg p "$prompt" '
    [.system[]?.text | select(startswith("x-anthropic-billing-header") | not)] as $sys
    | [.messages[] | .role as $r | (.content | if type == "string" then [{text: .}] else . end)[]
       | select(.text and .text != $p) | {r: $r, t: .text}] as $msg
    | def k: "≈\(. / 400 | round / 10)k tokens";
      "- size: \(($sys + [$msg[].t] | add | length) + (.tools | tojson | length) | k) (system prompt \($sys | add | length | k), tools \(.tools | tojson | length | k), messages \([$msg[].t] | add | length | k); chars / 4)"
  ' "$req"
  jq -r --arg p "$prompt" '[.system[]?.text | select(startswith("x-anthropic-billing-header") | not)]
    + [.messages[] | (.content | if type == "string" then [{text: .}] else . end)[] | .text // empty | select(. != $p)] | join("\n\n")' "$req" > "$dir/context.txt"
  jq -r --arg p "$prompt" '[.system[]?.text | select(startswith("x-anthropic-billing-header") | not)]
    + [.messages[] | select(.role == "user") | (.content | if type == "string" then [{text: .}] else . end)[] | .text // empty | select(. != $p)] | join("\n\n")' "$req" > "$dir/headed.txt"
  listed() { # listed <awk regex of the list's header line>: the names in the list under it
    awk -v head="$1" '
      $0 ~ head { on = 1; seen = 0; next }
      on && /^- / { x = substr($0, 3); sub(/: .*/, "", x); print x; seen = 1; next }
      on && seen { on = 0 }' "$dir/context.txt"
  }
  echo
  echo "### Tools sent up front"
  jq -r '.tools[] | "- \(.name)" + (if .defer_loading then " (deferred)" else "" end)' "$req" | sort -f
  echo
  echo "### Deferred tools (names listed for ToolSearch)"
  awk '/deferred tools/ && /ToolSearch/ { on = 1; next } on && /^$/ { on = 0 } on { sub(/: .*/, ""); print "- " $0 }' "$dir/context.txt" | sort -f
  echo
  echo "### Agent types"
  listed '^Available agent types' | sort -f | sed 's/^/- /'
  echo
  echo "### Skills listed to the model"
  listed '^The following skills are available' | sort -f | sed 's/^/- /'
  echo
  echo "### MCP servers"
  jq -r '.[] | "- \(.name) (\(.scope), \(.state))"' "$servers" 2>/dev/null | sort -f
  echo
  echo "### MCP server instructions"
  awk '/^# MCP Server Instructions/ { on = 1; next } on && (/^# / || /^The following skills/) { on = 0 } on && /^## / { print "- " substr($0, 4) }' "$dir/context.txt" | sort -f
  echo
  echo "### Prompt headings"
  { grep -E '^## ' "$dir/headed.txt"; grep -E '^# ' "$dir/context.txt"; } | sed 's/[[:space:]]*$//' | sort -fu | sed 's/^/- /'
fi
echo "types: $types (written by $version)"
