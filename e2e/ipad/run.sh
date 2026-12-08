#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../.."
work=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/zorid-ipad.XXXXXX")
bundle=dev.klac.WebViewVerification
simulator=
api_pid=
web_pid=
postgres=

cleanup() {
  if [[ -n "$web_pid" ]]; then kill "$web_pid" 2>/dev/null || true; fi
  if [[ -n "$api_pid" ]]; then kill "$api_pid" 2>/dev/null || true; fi
  if [[ -n "$postgres" && -d "$work/db" ]]; then
    "$postgres/pg_ctl" -D "$work/db" -m fast -w stop >/dev/null 2>&1 || true
  fi
  if [[ -n "$simulator" ]]; then
    xcrun simctl shutdown "$simulator" >/dev/null 2>&1 || true
    xcrun simctl delete "$simulator"
  fi
  rm -rf -- "$work"
}
trap cleanup EXIT

runtime=$(xcrun simctl list runtimes --json | jq -er '.runtimes[] | select(.isAvailable and .identifier == "com.apple.CoreSimulator.SimRuntime.iOS-26-2") | .identifier')
device=$(xcrun simctl list devicetypes --json | jq -er '.devicetypes[] | select(.name == "iPad (A16)") | .identifier')
simulator=$(xcrun simctl create "Zorid iPad verification" "$device" "$runtime")
xcrun simctl boot "$simulator"

export HOMEBREW_NO_AUTO_UPDATE=1
if ! brew list --versions postgresql@16 >/dev/null; then brew install postgresql@16; fi
postgres="$(brew --prefix postgresql@16)/bin"
"$postgres/initdb" -D "$work/db" -U zorid -A trust --no-locale -E UTF8 >"$work/initdb.log"
"$postgres/pg_ctl" -D "$work/db" -l "$work/postgres.log" -o "-h 127.0.0.1 -p 55432 -k $work" -w start

export ZORID_DATABASE_URL="postgres://zorid@127.0.0.1:55432/postgres?sslmode=disable"
export ZORID_API_URL="http://127.0.0.1:8080"
export ZORID_API_ORIGIN="$ZORID_API_URL"
export ZORID_WORKSPACE="ipad-verification"
go build -o "$work/zoridd" ./backend
go build -o "$work/zorid" ./cli
"$work/zoridd" migrate
user_token=$("$work/zoridd" provision -workspace "$ZORID_WORKSPACE" -actor ipad-user -kind user -role writer | jq -er .token)
export ZORID_TOKEN
ZORID_TOKEN=$("$work/zoridd" provision -workspace "$ZORID_WORKSPACE" -actor ipad-agent -kind agent -role writer | jq -er .token)
[[ "$ZORID_TOKEN" != "$user_token" ]]

"$work/zoridd" serve >"$work/backend.log" 2>&1 &
api_pid=$!
bun run build:web
(
  cd web
  exec bun ./node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port 4173 --strictPort
) >"$work/preview.log" 2>&1 &
web_pid=$!

for _ in {1..40}; do
  if curl --silent --fail --output /dev/null http://127.0.0.1:4173/; then break; fi
  sleep 1
done
curl --silent --fail --output /dev/null http://127.0.0.1:4173/
fixture=$("$work/zorid" object create --title "iPad 共編驗收" --key "$(uuidgen)" | jq -er .id)

app="$work/Verification.app"
mkdir "$app"
cp e2e/ipad/Info.plist e2e/ipad/scenario.js "$app/"
sdk=$(xcrun --sdk iphonesimulator --show-sdk-path)
xcrun swiftc -parse-as-library -sdk "$sdk" -target arm64-apple-ios18.0-simulator \
  -framework UIKit -framework WebKit e2e/ipad/Verification.swift -o "$app/Verification"
codesign --force --sign - "$app"
xcrun simctl bootstatus "$simulator" -b
xcrun simctl install "$simulator" "$app"

# Pass only the synthetic user credential to the WebView process. The
# distinct agent credential remains in the shell running the Go CLI.
export SIMCTL_CHILD_ZORID_IPAD_URL="http://127.0.0.1:4173/?workspace=$ZORID_WORKSPACE&object=$fixture"
export SIMCTL_CHILD_ZORID_IPAD_TOKEN="$user_token"
xcrun simctl launch "$simulator" "$bundle"
unset SIMCTL_CHILD_ZORID_IPAD_TOKEN user_token
container=$(xcrun simctl get_app_container "$simulator" "$bundle" data)
status="$container/Documents/status"

wait_for() {
  local expected=$1
  local actual=
  for _ in {1..40}; do
    if [[ -f "$status" ]]; then
      actual=$(cat "$status")
      if [[ "$actual" == failed* ]]; then
        printf '%s\n' "$actual" >&2
        return 1
      fi
      if [[ "$actual" == "$expected"* ]]; then
        printf '%s\n' "$actual"
        return 0
      fi
    fi
    sleep 1
  done
  printf 'No WebView result for stage %s\n' "$expected" >&2
  return 1
}

marked=$(wait_for "marked ")
first=${marked#marked }
for _ in {1..20}; do
  if "$work/zorid" block get --id "$fixture" --block "$first" >"$work/first.json" 2>/dev/null &&
    jq -e '.block.text == "研究方法"' "$work/first.json" >/dev/null; then break; fi
  sleep 0.2
done
jq -e '.block.text == "研究方法"' "$work/first.json" >/dev/null || {
  printf '%s\n' 'The starting paragraph did not finish syncing to the API.' >&2
  exit 1
}
inserted=$("$work/zorid" block edit --id "$fixture" --block "$first" --operation insertAfter --text "代理摘要" --key "$(uuidgen)" | jq -er .block.id)
wait_for passed
"$work/zorid" block get --id "$fixture" --block "$inserted" | jq -e '.block.text == "代理摘要"' >/dev/null
printf '%s\n' 'iPad WKWebView preserved the marked-text caret, committed Chinese text, and undid the local composition while retaining the agent summary.'
