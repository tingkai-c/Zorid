#!/usr/bin/env bash
set -euo pipefail
umask 022

if [[ $# != 2 ]]; then
  echo "Usage: bash desktop/linux-installer.sh VERSION OUTDIR" >&2
  exit 2
fi

version=$1
if [[ ! "$version" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]]; then
  echo "VERSION must use major.minor.patch." >&2
  exit 2
fi
if [[ "$(uname -s)" != Linux || "$(uname -m)" != x86_64 ]]; then
  echo "Building the Klac amd64 Debian installer requires Linux x86_64." >&2
  exit 2
fi

mkdir -p "$2"
output=$(cd "$2" && pwd)
repo=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$repo"
KLAC_RELEASE_VERSION="$version" bun run build:desktop

stage=$(mktemp -d "$output/.klac-linux.XXXXXX")
trap 'rm -rf "$stage"' EXIT
root=$stage/klac
app=$root/opt/Klac
mkdir -p "$app" "$root/DEBIAN" "$root/usr/bin" "$root/usr/share/applications"
cp -a desktop/dist/Klac-linux-x64/. "$app/"
# Chromium's setuid sandbox requires this helper to be owned by root in the archive.
chmod 4755 "$app/chrome-sandbox"
ln -s ../../opt/Klac/Klac "$root/usr/bin/klac"

cat > "$root/usr/share/applications/klac.desktop" <<'ENTRY'
[Desktop Entry]
Type=Application
Name=Klac
Exec=klac
Terminal=false
Categories=Office;
ENTRY

cat > "$root/DEBIAN/control" <<CONTROL
Package: klac
Version: $version
Section: editors
Priority: optional
Architecture: amd64
Maintainer: Klac <tingkai.chiu@gmail.com>
Installed-Size: $(du -sk "$root" | cut -f1)
Depends: libasound2t64 | libasound2, libatk-bridge2.0-0t64 | libatk-bridge2.0-0, libatk1.0-0t64 | libatk1.0-0, libatspi2.0-0t64 | libatspi2.0-0, libc6, libcairo2, libcups2t64 | libcups2, libdbus-1-3, libexpat1, libgbm1, libgcc-s1, libglib2.0-0t64 | libglib2.0-0, libgtk-3-0t64 | libgtk-3-0, libnspr4, libnss3, libpango-1.0-0, libudev1, libx11-6, libxcb1, libxcomposite1, libxdamage1, libxext6, libxfixes3, libxkbcommon0, libxrandr2
Description: Klac desktop application
Homepage: https://github.com/tingkai-c/Klac
CONTROL

dpkg-deb --root-owner-group --build "$root" "$stage/Klac-linux-amd64.deb"
mv "$stage/Klac-linux-amd64.deb" "$output/Klac-linux-amd64.deb"
