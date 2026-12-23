#!/bin/bash
# Makes the container image with no container engine, for CI: a job there has neither Docker
# nor the user IDs a build of the Dockerfile needs (deploy/runner/README.md). The web app is
# built already (make web). Each architecture's program goes on the Dockerfile's own base as
# one layer, with the settings of the Dockerfile's last stage, read from it here, so the two
# make the same image. It is put together in a registry of its own on this computer, and
# copied to the tags given, if any.
#   VERSION=v1.2.3 COMMIT=1a2b3c4 PLATFORMS="amd64 arm64" scripts/build-image.sh [tag...]
# With OUT set, the image is also written there as a file that `podman load` takes, for the
# first architecture.
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION=${VERSION:-dev} COMMIT=${COMMIT:-unknown} PLATFORMS=${PLATFORMS:-amd64}
for x in "$VERSION" "$COMMIT"; do
	[[ $x =~ ^[A-Za-z0-9][A-Za-z0-9.+_-]*$ ]] || { echo "build-image: \"$x\" is not a version or commit" >&2; exit 1; }
done
[ -f server/internal/webui/dist/index.html ] || { echo "build-image: build the web app first (make web)" >&2; exit 1; }
CRANE=github.com/google/go-containerregistry/cmd/crane@v0.22.1

work=$(mktemp -d)
registry=
trap '[ -z "$registry" ] || kill "$registry" 2>/dev/null; rm -rf "$work"' EXIT
GOBIN=$work go install "$CRANE"
crane=$work/crane

# The Dockerfile's last stage, a line for each instruction.
awk '/^FROM /{ stage = "" } { stage = stage $0 "\n" } END { printf "%s", stage }' Dockerfile |
	sed -e ':a' -e '/\\$/{N;s/ *\\\n */ /;ta' -e '}' | grep -v -e '^#' -e '^$' > "$work/stage"
# What is copied is written out below, so a change to it has to be made in both.
cat > "$work/copies" <<'COPIES'
COPY --from=server /out/preston /usr/local/bin/preston
COPY LICENSE /usr/share/doc/preston/LICENSE
COPY --from=server --chown=65532:65532 /out/data /data
COPIES
if ! grep '^COPY' "$work/stage" | cmp -s - "$work/copies" ||
	grep -qvE '^(FROM|COPY|ENV|VOLUME|EXPOSE|USER|ENTRYPOINT|CMD) ' "$work/stage"; then
	echo "build-image: the Dockerfile's last stage has changed; make the same change here" >&2
	exit 1
fi
value() { sed -n "s/^$1 //p" "$work/stage"; }
base=$(value FROM)
jq -n --arg env "$(value ENV)" --arg volume "$(value VOLUME)" --arg port "$(value EXPOSE)" --arg user "$(value USER)" \
	--argjson entrypoint "$(value ENTRYPOINT)" --argjson cmd "$(value CMD)" \
	--arg version "${VERSION#v}" --arg commit "$COMMIT" '{
		env: ($env | split(" ") | map(select(. != ""))),
		config: {
			Entrypoint: $entrypoint, Cmd: $cmd, User: $user,
			Volumes: {($volume): {}}, ExposedPorts: {($port + "/tcp"): {}},
			Labels: {
				"org.opencontainers.image.source": "https://github.com/locodarwin/preston",
				"org.opencontainers.image.revision": $commit,
				"org.opencontainers.image.version": $version
			}
		}
	}' > "$work/settings.json"

port=${PORT:-5055}
"$crane" registry serve --address "127.0.0.1:$port" --disk "$work" >"$work/registry.log" 2>&1 &
registry=$!
for _ in $(seq 1 50); do curl -fs "http://127.0.0.1:$port/v2/" >/dev/null && break; sleep 0.1; done
here=127.0.0.1:$port/preston

manifests=()
for arch in $PLATFORMS; do
	root=$work/root-$arch
	install -d "$root/usr/local/bin" "$root/usr/share/doc/preston" "$root/data"
	(cd server && CGO_ENABLED=0 GOOS=linux GOARCH=$arch go build -trimpath \
		-ldflags "-s -w -X github.com/locodarwin/preston/server/internal/version.Version=$VERSION -X github.com/locodarwin/preston/server/internal/version.Commit=$COMMIT" \
		-o "$root/usr/local/bin/preston" ./cmd/preston)
	install -m 0644 LICENSE "$root/usr/share/doc/preston/LICENSE"
	# The folders on the way are the base's own and are left out. /data is the
	# user's that Preston runs as (nonroot), so a new volume there starts as theirs.
	layer=$work/$arch.tar
	tar -C "$root" --mtime=@0 --owner=0 --group=0 --numeric-owner -cf "$layer" usr/local/bin/preston usr/share/doc/preston
	tar -C "$root" --mtime=@0 --owner=65532 --group=65532 --numeric-owner -rf "$layer" data
	gzip -n "$layer"
	"$crane" --platform "linux/$arch" mutate "$base" --append "$layer.gz" -t "$here:layer-$arch" >/dev/null
	"$crane" config "$here:layer-$arch" |
		jq -c --slurpfile s "$work/settings.json" '.config.Env += $s[0].env | .config *= $s[0].config' |
		"$crane" edit config "$here:layer-$arch" -t "$here:$arch" >/dev/null
	manifests+=(-m "$here:$arch")
done
if [ ${#manifests[@]} -gt 2 ]; then
	"$crane" index append "${manifests[@]}" -t "$here:image" >/dev/null
else
	"$crane" copy "${manifests[1]}" "$here:image" >/dev/null 2>&1
fi
[ -z "${OUT:-}" ] || "$crane" pull "$here:${PLATFORMS%% *}" "$OUT"
for tag in "$@"; do
	"$crane" copy "$here:image" "$tag"
done
"$crane" manifest "$here:image" | jq -r '"made " + (.manifests // [.config] | length | tostring) + " image(s), " + .mediaType'
