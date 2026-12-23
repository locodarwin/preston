#!/bin/bash
# Makes the desktop app's icons from the web app's mark, web/static/icon-512.png. Run it
# after that changes, and commit what it writes:
#   desktop/scripts/icons.sh
# ImageMagick draws them, in the container `make desktop` builds in if it isn't here.
set -euo pipefail
cd "$(dirname "$0")/../.."
# shellcheck disable=SC2016 # for the shell that draws them, not this one
draw='
set -e
from=web/static/icon-512.png icons=desktop/src-tauri/icons
for size in 32 128 256; do
	name=${size}x$size
	[ $size = 256 ] && name=128x128@2x
	convert "$from" -resize "${size}x$size" -strip "PNG32:$icons/$name.png"
done
convert "$from" -resize 72x72 -strip PNG32:desktop/ui/icon.png
convert "$from" -define icon:auto-resize=256,64,48,32,24,16 "$icons/icon.ico"
'
if command -v convert >/dev/null; then
	sh -c "$draw"
else
	container=$(command -v podman || command -v docker)
	"$container" build -q -t preston-desktop-build -f desktop/scripts/Containerfile desktop/scripts >/dev/null
	"$container" run --rm --security-opt label=disable -v "$PWD:/w" -w /w preston-desktop-build sh -c "$draw"
fi
