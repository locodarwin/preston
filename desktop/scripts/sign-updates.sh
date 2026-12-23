#!/bin/bash
# Signs a release's AppImage and Windows installer for the app's own updates, and writes
# latest.json, which installed apps read to find them. For the Release workflow, in a job
# that builds nothing, so that no build script ever runs beside the key.
#
#   desktop/scripts/sign-updates.sh <folder with the installers> <version, such as 1.2.0>
#
# The key is TAURI_SIGNING_PRIVATE_KEY and its password TAURI_SIGNING_PRIVATE_KEY_PASSWORD.
# docs/hosting.md, Releasing, says how they are made. PRESTON_DOWNLOADS is where the files
# will be, for a test; a release leaves it out.
set -euo pipefail
folder=$(cd "${1:?the folder with the installers}" && pwd)
version=${2:?the version}
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "$version is not a version, such as 1.2.0" >&2; exit 1; }
[ -n "${TAURI_SIGNING_PRIVATE_KEY:-}" ] || { echo "TAURI_SIGNING_PRIVATE_KEY is not set" >&2; exit 1; }
base=${PRESTON_DOWNLOADS:-https://github.com/locodarwin/preston/releases/download/v$version}
cd "$(dirname "$0")/.."

appimage=Preston_${version}_amd64.AppImage
setup=Preston_${version}_x64-setup.exe
for name in "$appimage" "$setup"; do
	[ -f "$folder/$name" ] || { echo "$folder has no $name" >&2; exit 1; }
	npx tauri signer sign --app-version "$version" "$folder/$name" >/dev/null
	[ -s "$folder/$name.sig" ] || { echo "$name was not signed" >&2; exit 1; }
done

# shellcheck disable=SC2016 # node's own quotes, not the shell's
FOLDER=$folder VERSION=$version BASE=$base APPIMAGE=$appimage SETUP=$setup node -e '
const { readFileSync, writeFileSync } = require("node:fs");
const { FOLDER, VERSION, BASE, APPIMAGE, SETUP } = process.env;
const of = (name) => ({ signature: readFileSync(`${FOLDER}/${name}.sig`, "utf8").trim(), url: `${BASE}/${name}` });
const latest = { version: VERSION, pub_date: new Date().toISOString(), platforms: { "linux-x86_64": of(APPIMAGE), "windows-x86_64": of(SETUP) } };
writeFileSync(`${FOLDER}/latest.json`, JSON.stringify(latest, null, "\t") + "\n");
'
rm "$folder/$appimage.sig" "$folder/$setup.sig"
echo "signed $appimage and $setup, and wrote latest.json"
