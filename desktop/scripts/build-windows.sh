#!/bin/bash
# Builds the Windows app on Linux (https://v2.tauri.app/distribute/windows-installer/):
# the installer, with NSIS, and the portable zip. `make desktop-windows` runs it in
# desktop/scripts/Containerfile. cargo-xwin fetches Microsoft's own C runtime and Windows
# SDK, under Microsoft's license for them, to link the app with. The Preston it runs on
# the computer is already in src-tauri/binaries (build-sidecar.sh).
# Nothing here can start the app: that takes Windows.
#   APP_VERSION=1.2.3 desktop/scripts/build-windows.sh <folder for the installer and zip>
set -euo pipefail
out=${1:?a folder}
mkdir -p "$out"
out=$(cd "$out" && pwd)
cd "$(dirname "$0")/.."
target=x86_64-pc-windows-msvc
version=${APP_VERSION:-0.0.0}
built=${CARGO_TARGET_DIR:-$PWD/src-tauri/target}/$target/release
command -v cargo >/dev/null || rustup-init -y --profile minimal --default-toolchain none --no-modify-path >/dev/null 2>&1
rustup toolchain install >/dev/null
rustup target add "$target"
npm ci --no-audit --no-fund
rm -rf "$built/bundle"
# The app has a tray icon, and on Linux Tauri's bundler stops without the system file that draws
# one there, whatever it builds for. The installer takes nothing from it, so a stand-in for
# pkg-config names a folder.
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/tools"
printf '#!/bin/sh\necho -L/usr/lib\n' > "$work/tools/pkg-config"
chmod +x "$work/tools/pkg-config"
PATH="$work/tools:$PATH" XWIN_ACCEPT_LICENSE=1 npx tauri build --runner cargo-xwin --target "$target" --bundles nsis --config "{\"version\":\"$version\"}"

# Both programs are for Windows on 64-bit PCs, and the app opens as a window, not a console.
kind() { case $(file -b "$1") in "PE32+ executable"*"($2)"*x86-64*) ;; *) echo "build-windows: $1 is not a 64-bit Windows program ($2)" >&2; exit 1 ;; esac; }
kind "$built/preston-desktop.exe" GUI
kind "$built/preston.exe" console
mv "$built/bundle/nsis/Preston_${version}_x64-setup.exe" "$out/"

# The same two programs the installer puts on disk, for running without installing. Its
# installer can't update this copy, so the app leaves it alone when portable.txt is here.
mkdir "$work/Preston"
cp "$built/preston-desktop.exe" "$built/preston.exe" "$work/Preston/"
printf 'This copy of Preston does not update itself. Download a newer zip to update it.\r\n' > "$work/Preston/portable.txt"
rm -f "$out/Preston_${version}_x64-portable.zip"
(cd "$work" && zip -qr "$out/Preston_${version}_x64-portable.zip" Preston)
