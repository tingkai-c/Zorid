#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../.."
work=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/zorid-native-auth.XXXXXX")
device_name=${1:?Set the iOS simulator device name}
evidence=${ZORID_IOS_EVIDENCE_DIR:-"$work/evidence"}
simulator=
postgres=
pids=()

cleanup() {
  local result=$?
  if [[ $result != 0 ]]; then
    for log in "$work"/{auth,api,gateway}.log; do
      if [[ -f "$log" ]]; then cat "$log"; fi
    done
    if [[ -n "$simulator" ]]; then
      xcrun simctl io "$simulator" screenshot "$evidence/failure.png" || true
      ui snapshot -i --timeout 15000 || true
    fi
  fi
  # The system Bash 3.2 treats an empty array as unset under set -u.
  for pid in ${pids[@]+"${pids[@]}"}; do kill "$pid" 2>/dev/null || true; done
  if [[ -n "$postgres" && -d "$work/db" ]]; then
    "$postgres/pg_ctl" -D "$work/db" -m fast -w stop >/dev/null 2>&1 || true
  fi
  if [[ -n "$simulator" ]]; then
    ui close || true
    xcrun simctl shutdown "$simulator" >/dev/null 2>&1 || true
    xcrun simctl delete "$simulator" >/dev/null 2>&1 || true
  fi
  rm -rf -- "$work"
}

ui() {
  bunx agent-device@0.21.36 "$@"
}

trap cleanup EXIT
mkdir -p "$evidence"

bundle=dev.klac.mobile
export HOMEBREW_NO_AUTO_UPDATE=1
if ! brew list --versions postgresql@16 >/dev/null; then
  # Keep simulator startup out of the Homebrew installation window.
  if ! brew install postgresql@16; then
    sleep 3
    brew install postgresql@16
  fi
fi
postgres="$(brew --prefix postgresql@16)/bin"

runtime=$(xcrun simctl list runtimes --json | jq -er '.runtimes[] | select(.isAvailable and .identifier == "com.apple.CoreSimulator.SimRuntime.iOS-26-2") | .identifier')
device=$(xcrun simctl list devicetypes --json | jq -er --arg name "$device_name" '.devicetypes[] | select(.name == $name) | .identifier')
simulator=$(xcrun simctl create "Zorid native auth – $device_name" "$device" "$runtime")
xcrun simctl boot "$simulator"

"$postgres/initdb" -D "$work/db" -U zorid -A trust --no-locale -E UTF8 >"$work/initdb.log"
"$postgres/pg_ctl" -D "$work/db" -l "$work/postgres.log" -o "-h 127.0.0.1 -p 55432 -k $work" -w start

export ZORID_DATABASE_URL="postgres://zorid@127.0.0.1:55432/postgres?sslmode=disable"
export AUTH_DATABASE_URL="$ZORID_DATABASE_URL"
export AUTH_PUBLIC_URL="http://localhost:4173"
export ZORID_AUTH_ISSUER="$AUTH_PUBLIC_URL"
export ZORID_AUTH_JWKS_URL="http://127.0.0.1:3001/api/auth/jwks"
export ZORID_SEARCH_WORKER=off
export ZORID_SIGNUP_MODE=self-service
export BETTER_AUTH_SECRET
BETTER_AUTH_SECRET=$(openssl rand -hex 32)
export GOOGLE_CLIENT_ID=fixture-client GOOGLE_CLIENT_SECRET=fixture-secret
bun --preload ./auth/test/google-provider.ts ./auth/src/main.ts >"$work/auth.log" 2>&1 &
pids+=("$!")
go build -o "$work/zoridd" ./backend
"$work/zoridd" migrate
"$work/zoridd" serve >"$work/api.log" 2>&1 &
pids+=("$!")

bun run build:web
bun e2e/ios/native-auth-gateway.ts >"$work/gateway.log" 2>&1 &
pids+=("$!")
export ZORID_MOBILE_URL="$AUTH_PUBLIC_URL"
bun run --cwd mobile sync ios
xcodebuild -project mobile/ios/App/App.xcodeproj -scheme App -configuration Debug \
  -destination "platform=iOS Simulator,id=$simulator" -derivedDataPath "$work/build" \
  CODE_SIGN_IDENTITY=- CODE_SIGNING_REQUIRED=NO -quiet build

curl --silent --fail "$AUTH_PUBLIC_URL/api/auth/providers" | jq -e '.google == true and .signupMode == "self-service"'
app="$work/build/Build/Products/Debug-iphonesimulator/App.app"
for product in "$app/PlugIns/PDFShareExtension.appex" "$app"; do
  codesign --force --sign - --entitlements mobile/ios/App/Shared/AppGroup.entitlements "$product"
done
xcrun simctl bootstatus "$simulator" -b
xcrun simctl install "$simulator" "$app"
xcrun simctl launch "$simulator" com.apple.mobilesafari
ui open "$bundle" --platform ios --udid "$simulator" --timeout 120000
# The first WebView capture can start the XCTest runner when simulator AX
# does not cross the WebKit accessibility boundary. Include the cold runner build in the deadline.
ui snapshot -i --timeout 180000

start='role=button label="在瀏覽器登入"'
ui wait "$start" 30000
xcrun simctl io "$simulator" screenshot "$evidence/01-app-sign-in.png"
ui click "$start"
# Wait for the native handoff to finish before the UI driver attaches to
# Safari. Launching Safari while the app opens the URL can hide the new tab.
for _ in {1..30}; do
  if grep -Fq "Device verification page requested" "$work/gateway.log"; then break; fi
  sleep 1
done
grep -Fq "Device verification page requested" "$work/gateway.log"
ui open com.apple.mobilesafari --platform ios --udid "$simulator" --timeout 120000
# On a clean compact simulator Safari may introduce its redesigned toolbar
# in a popover that hides the page's accessibility elements.
if ui wait 'role=button label="Close"' 8000 --scope "dismiss popup"; then
  ui click 'role=button label="Close"'
fi
google='role=button label="使用 Google 帳戶繼續"'
ui wait "$google" 30000
xcrun simctl io "$simulator" screenshot "$evidence/02-safari-sign-in.png"
ui click "$google"

review='role=button label="查看授權請求"'
ui wait "$review" 30000
ui click "$review"
approve='role=button label="授權裝置"'
ui wait "$approve" 30000
xcrun simctl io "$simulator" screenshot "$evidence/03-review.png"
ui click "$approve"
ui wait 'label="已授權裝置"' 30000
xcrun simctl io "$simulator" screenshot "$evidence/04-approved.png"

# The return link only brings the app forward. The app polls Better Auth and
# exchanges the approved device grant for its own native session.
return_link='role=link label="返回 Zorid 應用程式"'
ui wait "$return_link" 10000
ui click "$return_link"
if ui alert wait 5000; then
  xcrun simctl io "$simulator" screenshot "$evidence/04-return-prompt.png"
  ui alert accept
fi
ui open "$bundle" --platform ios --udid "$simulator" --timeout 120000
wait_workspace() {
  local logout='role=button label="登出"'
  if [[ "$device_name" == iPhone* ]] && ! ui wait "$logout" 5000; then
    local sidebar='role=button label="展開物件側欄"'
    ui wait "$sidebar" 30000
    ui click "$sidebar"
  fi
  ui wait "$logout" 30000
}
wait_workspace
xcrun simctl io "$simulator" screenshot "$evidence/05-signed-in.png"

# Verify a fresh WebView can obtain a JWT from Keychain and that sign-out
# deletes only the mobile session (the browser still owns its own session).
count_sessions() {
  "$postgres/psql" "$AUTH_DATABASE_URL" --no-align --tuples-only --quiet -c 'SELECT count(*) FROM zorid_auth.session'
}
test "$(count_sessions)" = 2
xcrun simctl terminate "$simulator" "$bundle"
ui open "$bundle" --platform ios --udid "$simulator" --timeout 120000
wait_workspace
xcrun simctl io "$simulator" screenshot "$evidence/06-restored.png"
ui click 'role=button label="登出"'
ui wait "$start" 30000
test "$(count_sessions)" = 1
xcrun simctl terminate "$simulator" "$bundle"
ui open "$bundle" --platform ios --udid "$simulator" --timeout 120000
ui wait "$start" 30000
xcrun simctl io "$simulator" screenshot "$evidence/07-signed-out.png"
printf '%s\n' "$device_name authorized in Safari, restored the device session after relaunch, and revoked it on sign-out."
