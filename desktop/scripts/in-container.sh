#!/bin/bash
# Builds and tries the Linux app inside desktop/scripts/Containerfile's Ubuntu 22.04, for
# `make desktop`: tests, the AppImage, and a try of it. The Preston it runs on this
# computer is already in src-tauri/binaries. APP_VERSION, when set, is the version it is
# built as. The AppImage goes to /out.
set -eu
command -v cargo >/dev/null || rustup-init -y --profile minimal --default-toolchain none >/dev/null 2>&1
# The Rust that rust-toolchain.toml names.
rustup toolchain install >/dev/null
npm ci --no-audit --no-fund
(cd src-tauri && cargo test)
# Only this build's AppImage.
rm -rf /target/release/bundle
set -- --bundles appimage
[ -z "${APP_VERSION:-}" ] || set -- "$@" --config "{\"version\":\"$APP_VERSION\"}"
APPIMAGE_EXTRACT_AND_RUN=1 NO_STRIP=1 npx tauri build "$@"
scripts/smoke.sh /target/release/preston-desktop /smoke
cp /target/release/bundle/appimage/*.AppImage /out/
