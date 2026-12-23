#!/bin/bash
# One runner slot, as the preston-ci user: asks GitHub for a registration good for one job,
# runs a fresh container with it, and when the job is done does it again. The token that
# asks lives in this user's home, which no container sees. See README.md here.
#   slot.sh <number>
#   slot.sh check [command...]   the container alone, with a slot's limits and no GitHub
set -u
# Enough to be quick, and low enough in priority not to get in the way. Browser tests
# at 6 workers crash at podman's usual limit of 2048 processes.
# shellcheck disable=SC2054 # the commas are podman's own list of capabilities
limits=(--shm-size=2g --cpus=16 --memory=24g --cpu-shares=256 --pids-limit=32768
	--cap-drop=all --cap-add=CHOWN,DAC_OVERRIDE,FOWNER,SETUID,SETGID,KILL
	--security-opt=no-new-privileges
	--tmpfs=/small-disk:rw,nosuid,nodev,noexec,size=32m,mode=1777) # filled up by the full-disk tests
image=localhost/preston-runner:latest
slot=${1:?a slot number, or check}
if [ "$slot" = check ]; then
	exec podman run --rm "${limits[@]}" "$image" "$@"
fi

auth=$HOME/.config/preston-runner/auth # "Authorization: Bearer <token>", from setup.sh
api=https://api.github.com/repos/locodarwin/preston/actions/runners/generate-jitconfig

while true; do
	body=$(jq -nc --arg name "wintermute-preston-$slot-$(date +%s)" \
		'{name: $name, runner_group_id: 1, labels: ["self-hosted", "preston"], work_folder: "_work"}')
	if ! jit=$(curl -fsS -X POST -H "@$auth" -H 'Accept: application/vnd.github+json' \
		-H 'X-GitHub-Api-Version: 2022-11-28' -d "$body" "$api" | jq -er .encoded_jit_config); then
		echo "GitHub gave no registration; trying again in a minute" >&2
		sleep 60
		continue
	fi
	# --replace: a container left by a slot stopped mid-job (setup.sh restarting the
	# slots) keeps the name, and would refuse every one after it.
	printf 'JITCONFIG=%s\n' "$jit" | podman run --rm -i --replace --env-file /dev/stdin \
		--name "preston-runner-$slot" --hostname "preston-runner-$slot" \
		"${limits[@]}" "$image" || sleep 10
done
