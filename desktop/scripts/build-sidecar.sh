#!/bin/sh
# Builds the Preston program the app runs, with its pages inside, under the name Tauri
# wants beside the app. The web app comes first, as for any build of Preston; SKIP_WEB=1
# takes the one already built. TARGET names the system, for a cross-build; without it,
# this computer's.
set -eu
cd "$(dirname "$0")/../.."
triple=${TARGET:-$(rustc -vV | sed -n 's/^host: //p')}
case $triple in
x86_64-pc-windows-*) GOOS=windows GOARCH=amd64 ext=.exe ;;
x86_64-unknown-linux-*) GOOS=linux GOARCH=amd64 ext= ;;
*) echo "build-sidecar: the desktop app is not made for $triple" >&2; exit 1 ;;
esac
export GOOS GOARCH
if [ "${SKIP_WEB:-}" != 1 ]; then
	(unset GOOS GOARCH; cd web && npm ci --no-audit --no-fund && npm run build)
	dist=server/internal/webui/dist
	find "$dist" -mindepth 1 ! -name .gitkeep -delete
	cp -R web/build/. "$dist/"
fi
mkdir -p desktop/src-tauri/binaries
cd server
CGO_ENABLED=0 go build -trimpath -ldflags "-s -w -X github.com/locodarwin/preston/server/internal/version.Version=${PRESTON_VERSION:-dev} -X github.com/locodarwin/preston/server/internal/version.Commit=${PRESTON_COMMIT:-unknown}" \
	-o "../desktop/src-tauri/binaries/preston-$triple$ext" ./cmd/preston
