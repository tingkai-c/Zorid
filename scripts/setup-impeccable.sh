#!/bin/sh
set -eu

cd "$(dirname "$0")/.."

version=4.13.2
checksum=92cc0f6b8a7798816a739710bb41dc570ff9e711d0975054f4473cf630020385
release="https://github.com/pbakaus/impeccable/releases/download/skill-v${version}/universal.zip"
temp_dir=$(mktemp -d)
trap 'rm -rf "$temp_dir"' EXIT
archive="$temp_dir/impeccable.zip"

curl -fsSL "$release" -o "$archive"
if command -v sha256sum >/dev/null 2>&1; then
  printf '%s  %s\n' "$checksum" "$archive" | sha256sum -c -
else
  printf '%s  %s\n' "$checksum" "$archive" | shasum -a 256 -c -
fi

unzip -oq "$archive" '.agents/skills/impeccable/*'
printf 'Impeccable %s installed in .agents/skills/impeccable. Reload Codex to use $impeccable.\n' "$version"
