#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../.."
work=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/zorid-ios.XXXXXX")
simulator=
server_pid=

cleanup() {
  if [[ -n "$server_pid" ]]; then kill "$server_pid" 2>/dev/null || true; fi
  if [[ -n "$simulator" ]]; then
    xcrun simctl shutdown "$simulator" >/dev/null 2>&1 || true
    xcrun simctl delete "$simulator" >/dev/null 2>&1 || true
  fi
  rm -rf -- "$work"
}

trap cleanup EXIT

bundle=dev.klac.mobile
group=group.dev.klac.mobile
runtime=$(xcrun simctl list runtimes --json | jq -er '.runtimes[] | select(.isAvailable and .identifier == "com.apple.CoreSimulator.SimRuntime.iOS-26-2") | .identifier')
device=$(xcrun simctl list devicetypes --json | jq -er '.devicetypes[] | select(.name == "iPhone 17") | .identifier')
simulator=$(xcrun simctl create "Zorid iOS PDF Share" "$device" "$runtime")
xcrun simctl boot "$simulator"

bun run build:web
ZORID_MOBILE_URL=http://127.0.0.1:4173 bun run --cwd mobile sync ios
xcodebuild -project mobile/ios/App/App.xcodeproj -scheme App -configuration Debug \
  -destination "platform=iOS Simulator,id=$simulator" -derivedDataPath "$work/build" \
  CODE_SIGN_IDENTITY=- CODE_SIGNING_REQUIRED=NO -quiet build

app="$work/build/Build/Products/Debug-iphonesimulator/App.app"
extension="$app/PlugIns/PDFShareExtension.appex"
# Ad hoc signing supplies the capabilities to the simulator without a profile.
for product in "$extension" "$app"; do
  codesign --force --sign - --entitlements mobile/ios/App/Shared/AppGroup.entitlements "$product"
  codesign -d --entitlements - --xml "$product" >"$work/entitlements.plist"
  /usr/libexec/PlistBuddy -c 'Print :com.apple.security.application-groups:0' "$work/entitlements.plist" | grep -Fx "$group"
done
/usr/libexec/PlistBuddy -c 'Print :NSExtension:NSExtensionPointIdentifier' "$extension/Info.plist" | grep -Fx com.apple.share-services

python3 -u e2e/ios/pdf-share-fixture.py >"$work/server.log" 2>&1 &
server_pid=$!
for _ in {1..20}; do
  if curl --silent --fail --output /dev/null http://127.0.0.1:4173/; then break; fi
  sleep 0.2
done
curl --silent --fail --output /dev/null http://127.0.0.1:4173/
xcrun simctl bootstatus "$simulator" -b
xcrun simctl install "$simulator" "$app"
xcrun simctl launch "$simulator" "$bundle"

# The fixture page calls the production plugin. Seed a group entry after the
# first pending() so the group container has been made available to the app.
for _ in {1..30}; do
  if grep -Eq 'GET /ready HTTP/' "$work/server.log"; then break; fi
  sleep 1
done
cat "$work/server.log"
grep -Eq 'GET /ready HTTP/' "$work/server.log"
container=$(xcrun simctl get_app_container "$simulator" "$bundle" "$group")
id=6f97f4ce-80f6-4f36-8f92-c61356d650a1
entry="$container/SharedPDFs/$id"
mkdir -p "$entry"
python3 -c 'import sys; print("%PDF-1.4"); sys.stdout.write("x" * (512 * 1024)); print("%%EOF")' >"$entry/fixture.pdf"

for _ in {1..30}; do
  if grep -Eq 'GET /(passed|failed)' "$work/server.log"; then break; fi
  sleep 1
done
cat "$work/server.log"
grep -Eq 'GET /passed HTTP/' "$work/server.log"
test ! -e "$entry"
printf '%s\n' 'The iOS simulator launched Zorid and verified the App Group, share extension bundle, and native PDF bridge.'

# Launch a test-only sender that opens the real iOS share sheet for a
# two-page PDF. Check that the extension publishes identical bytes.
fixture="$work/ShareFixture.app"
mkdir "$fixture"
cp e2e/ios/ShareFixture.plist "$fixture/Info.plist"
bun -e 'import { pdf } from "./e2e/file-fixtures.ts"; process.stdout.write(pdf("Desktop import - Page 1", "Same source - Page 2"))' >"$fixture/Zorid fixture.pdf"
xcrun swiftc -parse-as-library -sdk "$(xcrun --sdk iphonesimulator --show-sdk-path)" \
  -target arm64-apple-ios18.0-simulator -framework UIKit \
  e2e/ios/ShareFixture.swift -o "$fixture/ShareFixture"
codesign --force --sign - "$fixture"
xcrun simctl install "$simulator" "$fixture"
fixture_bundle=dev.klac.ShareFixture

share_ui() {
  bunx agent-device@0.21.36 "$@"
}
share_ui open "$fixture_bundle" --platform ios --udid "$simulator" --timeout 120000
share_ui snapshot -i --timeout 120000
xcrun simctl io "$simulator" screenshot "$work/share-before.png"
share_ui click 'role=cell label="Zorid"'

wait_for_pdf() {
  local attempt limit=$1
  for ((attempt = 0; attempt < limit; attempt++)); do
    set -- "$container"/SharedPDFs/*/*.pdf
    if [[ $# -eq 1 && -f "$1" ]]; then
      shared_file=$1
      return 0
    fi
    sleep 1
  done
  return 1
}

if ! wait_for_pdf 8; then
  # The share sheet is hosted remotely. Its accessibility frame can be
  # relative to that sheet, so fall back to the label's screen position.
  share_ui open "$fixture_bundle" --platform ios --udid "$simulator" --relaunch --timeout 120000
  share_ui snapshot -i --timeout 120000
  xcrun simctl io "$simulator" screenshot "$work/share-retry.png"
  if coordinates=$(swift e2e/ios/share-target.swift "$work/share-retry.png"); then
    read -r x y <<<"$coordinates"
    share_ui press "$x" "$y"
  fi
fi

if ! wait_for_pdf 20; then
  xcrun simctl io "$simulator" screenshot "$work/share-after.png"
  share_ui snapshot -i --observe-only --force-full --timeout 30000 || true
  xcrun simctl spawn "$simulator" log show --last 2m --style compact --info \
    --predicate 'process == "PDFShareExtension" OR eventMessage CONTAINS "dev.klac.mobile.PDFShareExtension"' || true
  find "$(dirname "$container")" -path '*/SharedPDFs/*' -print
  if [[ -n "${ZORID_IOS_EVIDENCE_DIR:-}" ]]; then
    mkdir -p "$ZORID_IOS_EVIDENCE_DIR"
    cp "$work"/share-*.png "$ZORID_IOS_EVIDENCE_DIR/"
  fi
  share_ui close
  printf '%s\n' 'The extension did not publish one shared PDF.' >&2
  exit 1
fi
share_ui close
cmp "$fixture/Zorid fixture.pdf" "$shared_file"
printf '%s\n' 'The iOS system share sheet saved the original two-page PDF through Zorid’s share extension.'
