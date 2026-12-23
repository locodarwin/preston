#!/bin/bash
# Runs in-container.sh in CI, where a job is in a container already and can't start
# another: the runner's image holds the same Ubuntu 22.04 as a folder (deploy/runner),
# and bubblewrap makes it the root, with no more rights than the job has.
#   desktop/scripts/in-jammy.sh <folder for the cargo cache, the build and the try>
set -euo pipefail
out=${1:?a folder}
jammy=${JAMMY:-/opt/jammy}
app=$(cd "$(dirname "$0")/.." && pwd)
mkdir -p "$out"/{cargo,target,smoke}
out=$(cd "$out" && pwd)
# A copy: the container's own is a mount bubblewrap may not make again.
cp /etc/resolv.conf "$out/resolv.conf"
# The one person in there is the job's own user, whom D-Bus looks up by number.
printf 'root:x:0:0:root:/root:/bin/bash\nrunner:x:%s:%s::/smoke:/bin/bash\n' "$(id -u)" "$(id -g)" > "$out/passwd"
exec bwrap --ro-bind "$jammy" / --dev-bind /dev /dev --ro-bind /proc /proc --tmpfs /tmp --tmpfs /run \
	--ro-bind "$out/resolv.conf" /etc/resolv.conf --ro-bind "$out/passwd" /etc/passwd \
	--bind "$app" /app --bind "$out/cargo" /cargo --bind "$out/target" /target --bind "$out/smoke" /smoke \
	--clearenv --setenv HOME /smoke --setenv CARGO_HOME /cargo --setenv RUSTUP_HOME /cargo/rustup \
	--setenv CARGO_TARGET_DIR /target --setenv PATH /cargo/bin:/usr/local/bin:/usr/bin:/bin \
	--setenv APP_VERSION "${APP_VERSION:-}" --setenv LANG C.UTF-8 \
	--chdir /app bash scripts/in-container.sh
