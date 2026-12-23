#!/bin/sh
# Holds the workflows to Preston's own runner (deploy/runner), for `make lint` and CI: every
# job asks for it and nothing else, no job wants a container or a service (the runner has
# no Docker), and nothing starts from a pull request, since one from a fork brings its own
# code. The runner refuses those by itself too (deploy/runner/job-started.sh); this says
# so before a push does.
#   scripts/check-workflows.sh [folder]
set -eu
dir=${1:-$(dirname "$0")/../.github/workflows}
awk '
	function bad(why) { printf "%s:%d: %s\n", FILENAME, FNR, why; failed = 1 }
	{ line = $0; sub(/(^|[ \t])#.*/, "", line); sub(/[ \t]+$/, "", line) }
	line ~ /runs-on/ && line !~ /^ +runs-on: \[self-hosted, preston\]$/ { bad("a job runs on runs-on: [self-hosted, preston], as written here") }
	line ~ /\.github\/workflows\// && line ~ /uses/ && line !~ /uses: \.\/\.github\/workflows\/[a-z-]+\.yml$/ { bad("a workflow of another repository chooses its own runner") }
	line ~ /^    .?(container|services).?:/ { bad("the runner has no Docker, so no container and no services") }
	line ~ /pull_request|workflow_run|issue_comment|repository_dispatch/ { bad("workflows start from a push or by hand, never from a pull request") }
	line ~ /self-hosted, preston/ { jobs++ }
	END { if (!jobs) { print "no job was found to check"; failed = 1 } exit failed }
' "$dir"/*.y*ml
