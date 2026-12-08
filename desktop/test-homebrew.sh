#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 1 || $# -gt 2 ]]; then
  echo "Usage: $0 NEW_CASK [PREVIOUS_CASK]" >&2
  exit 1
fi

: "${HOMEBREW_GITHUB_API_TOKEN:?Set HOMEBREW_GITHUB_API_TOKEN with read access to the release repository}"
export HOMEBREW_NO_AUTO_UPDATE=1
if brew list --cask -1 | grep -Fx zorid >/dev/null; then
  echo "Use a Homebrew installation without an installed Zorid cask" >&2
  exit 1
fi

smoke_directory=$(mktemp -d)
tap="tingkai-c/zorid"
if brew tap | grep -Fxq "$tap"; then
  echo "Use a clean Homebrew installation without the production Zorid tap." >&2
  exit 1
fi
cask="$tap/zorid"
tap_repo="$smoke_directory/tap"
app_directory="$smoke_directory/Applications"
export HOMEBREW_CACHE="$smoke_directory/cache"

cleanup() {
  if brew list --cask -1 | grep -Fx zorid >/dev/null; then
    brew uninstall --cask "$cask" || true
  fi
  brew untap "$tap" >/dev/null 2>&1 || true
  rm -rf -- "$smoke_directory"
}
trap cleanup EXIT

mkdir -p "$tap_repo/Casks" "$tap_repo/cmd" "$app_directory"
cp "$(dirname "$0")/../cmd/brew-zorid-update" "$tap_repo/cmd/"
git -C "$tap_repo" init -q
git -C "$tap_repo" add cmd
git -C "$tap_repo" config user.name "Zorid Homebrew Test"
git -C "$tap_repo" config user.email "zorid-homebrew-test@example.invalid"

stage_cask() {
  cp "$1" "$tap_repo/Casks/zorid.rb"
  git -C "$tap_repo" add Casks/zorid.rb
  git -C "$tap_repo" commit -qm "Test $(cask_version "$1")"
}

cask_version() {
  sed -n 's/^  version "\([0-9.]*\)"$/\1/p' "$1"
}

verify_app() {
  local expected_version=$1 app plist executable signature
  app="$app_directory/Zorid.app"
  plist="$app/Contents/Info.plist"
  test -n "$expected_version"
  test "$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$plist")" = "$expected_version"
  executable=$(/usr/libexec/PlistBuddy -c 'Print CFBundleExecutable' "$plist")
  lipo "$app/Contents/MacOS/$executable" -verify_arch "$(uname -m)"
  lipo "$app/Contents/Helpers/zorid" -verify_arch "$(uname -m)"
  codesign --verify --deep --strict "$app"
  "$(brew --prefix)/bin/zorid" --help | grep -F 'zorid object create' >/dev/null
  signature=$(codesign --display --verbose=2 "$app" 2>&1)
  if ! grep -Fxq 'Signature=adhoc' <<< "$signature"; then
    spctl --assess --type execute "$app"
  fi

  local profile pid port attempt
  profile=$(mktemp -d "$smoke_directory/profile.XXXXXX")
  "$app/Contents/MacOS/$executable" --user-data-dir="$profile" --remote-debugging-port=0 > "$profile/launch.log" 2>&1 &
  pid=$!
  for attempt in {1..60}; do
    if [[ -s "$profile/DevToolsActivePort" ]]; then
      port=$(head -1 "$profile/DevToolsActivePort")
      if curl -fsS "http://127.0.0.1:$port/json/list" | jq -e 'any(.[]; .type == "page" and (.url | startswith("klac://app/")))' >/dev/null; then
        kill "$pid"
        wait "$pid" || true
        return 0
      fi
    fi
    kill -0 "$pid" 2>/dev/null || break
    sleep 1
  done
  cat "$profile/launch.log" >&2
  kill "$pid" 2>/dev/null || true
  wait "$pid" || true
  return 1
}

stage_cask "${2:-$1}"
brew tap "$tap" "$tap_repo"
if brew command trust >/dev/null 2>&1; then brew trust "$tap"; fi
brew install --cask --require-sha --appdir="$app_directory" "$cask"
verify_app "$(cask_version "${2:-$1}")"

if [[ $# -eq 2 ]]; then
  stage_cask "$1"
  git -C "$(brew --repository "$tap")" pull --ff-only
  # Brew filters GH_CONFIG_DIR. Use the standard login location on the
  # ephemeral hosted runner, just as gh auth login does on a user's Mac.
  if [[ ${RUNNER_ENVIRONMENT:-} == github-hosted ]]; then
    printf '%s' "$HOMEBREW_GITHUB_API_TOKEN" | env -u GH_CONFIG_DIR -u GH_TOKEN -u GITHUB_TOKEN gh auth login --hostname github.com --git-protocol https --with-token --insecure-storage
  fi
  env -u GH_CONFIG_DIR -u GH_TOKEN -u GITHUB_TOKEN gh auth token --hostname github.com >/dev/null
  HOMEBREW_CASK_OPTS="--appdir=$app_directory --require-sha" env -u GH_TOKEN -u GITHUB_TOKEN -u HOMEBREW_GITHUB_API_TOKEN brew zorid-update
  verify_app "$(cask_version "$1")"
fi
