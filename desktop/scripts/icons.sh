#!/bin/bash
# Makes the desktop app's icons from Preston's mark, desktop/icon.svg. Run it after that
# changes, and commit what it writes:
#   desktop/scripts/icons.sh        the desktop app's
#   desktop/scripts/icons.sh web    the web app's too, in web/static
# rsvg-convert and ImageMagick draw them, in the container `make desktop` builds in.
set -euo pipefail
cd "$(dirname "$0")/../.."
container=$(command -v podman || command -v docker)
"$container" build -q -t preston-desktop-linux --target linux -f desktop/scripts/Containerfile desktop/scripts >/dev/null
# shellcheck disable=SC2016 # for the shell that draws them, not this one
"$container" run --rm -i --security-opt label=disable -v "$PWD:/w" -w /w preston-desktop-linux sh -s -- "${1:-}" <<'DRAW'
set -e
work=$(mktemp -d)
draw() { rsvg-convert -w "$2" -h "$2" "$1" -o "$work/one.png" && convert "$work/one.png" -strip "PNG32:$3"; }
mark=desktop/icon.svg icons=desktop/src-tauri/icons
draw $mark 32 $icons/32x32.png
draw $mark 128 $icons/128x128.png
draw $mark 256 "$icons/128x128@2x.png"
draw $mark 72 desktop/ui/icon.png
sizes=
for size in 256 64 48 32 24 16; do
	draw $mark $size "$work/$size.png"
	sizes="$sizes $work/$size.png"
done
# shellcheck disable=SC2086 # one word for each size
convert $sizes $icons/icon.ico
[ "$1" = web ] || exit 0
cp $mark web/static/favicon.svg
draw $mark 192 web/static/icon-192.png
draw $mark 512 web/static/icon-512.png
# Where the system cuts the shape, the green goes to the edges and the notebook is smaller.
sed -e 's/ rx="8"//' -e 's|^\(<svg[^>]*><rect[^>]*>\)\(.*\)</svg>|\1<g transform="translate(16 16) scale(.8) translate(-16 -16)">\2</g></svg>|' $mark >"$work/full.svg"
draw "$work/full.svg" 180 web/static/apple-touch-icon.png
draw "$work/full.svg" 192 web/static/icon-maskable-192.png
draw "$work/full.svg" 512 web/static/icon-maskable-512.png
DRAW
