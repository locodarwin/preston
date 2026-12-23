#!/bin/bash
# Runs one job: Postgres for the Go tests, then the runner with the one-job registration
# slot.sh made for it (JITCONFIG). The runner takes its job, and the container ends with
# it. With "check" it shows that everything a job needs is here, and ends.
set -eu
here=/opt/preston-runner
cd /home/runner/actions-runner

# Throwaway data, and the container is new each time: no need to wait for the disk.
cat > /etc/postgresql/17/main/conf.d/runner.conf <<'CONF'
listen_addresses = 'localhost'
fsync = off
synchronous_commit = off
full_page_writes = off
max_connections = 300
max_locks_per_transaction = 256
CONF
pg_ctlcluster 17 main start
for _ in $(seq 1 30); do pg_isready -q && break; sleep 0.5; done
runuser -u postgres -- psql -q -c "CREATE ROLE preston LOGIN SUPERUSER PASSWORD 'preston'" 2>/dev/null || true
runuser -u postgres -- createdb -O preston preston 2>/dev/null || true

config=${JITCONFIG:-}
unset JITCONFIG
as_runner=(setpriv --reuid=runner --regid=runner --init-groups --no-new-privs
	env HOME=/home/runner USER=runner "PATH=/home/runner/.cargo/bin:$PATH"
	"ACTIONS_RUNNER_HOOK_JOB_STARTED=$here/job-started.sh")

if [ "${1:-}" = check ]; then
	shift
	PGPASSWORD=preston psql -h localhost -U preston -d preston -Atc 'select version()'
	# shellcheck disable=SC2016 # for the job's shell
	"${as_runner[@]}" bash -c '
		set -eu
		id -un
		for tool in git jq gh zip dpkg-deb rpmbuild makensis clang lld-link llvm-rc cargo-xwin rustup-init bwrap; do
			command -v "$tool" >/dev/null || { echo "no $tool" >&2; exit 1; }
		done
		./run.sh --version
		! touch "$ACTIONS_RUNNER_HOOK_JOB_STARTED" 2>/dev/null
		bwrap --ro-bind /opt/jammy / --dev-bind /dev /dev --ro-bind /proc /proc sh -c "grep PRETTY /etc/os-release"
	'
	# Anything more is a command to run as a job would, to try one by hand.
	[ $# = 0 ] || exec "${as_runner[@]}" "$@"
	echo "The runner's image is ready."
	exit 0
fi

: "${config:?a one-job registration from slot.sh}"
exec "${as_runner[@]}" ./run.sh --jitconfig "$config"
