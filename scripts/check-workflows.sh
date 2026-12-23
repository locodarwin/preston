#!/bin/sh
# Holds the workflows to building and testing on GitHub's own runners, for `make lint` and
# CI: none may publish anything, so none has a secret or a right to write, and none
# starts from an event that gives a stranger's code more than that.
#   scripts/check-workflows.sh [folder]
set -eu
dir=${1:-$(dirname "$0")/../.github/workflows}
awk '
	function bad(why) { printf "%s:%d: %s\n", FILENAME, FNR, why; failed = 1 }
	function ends() { if (file != "" && !closed) { printf "%s: has no \"permissions: {}\" at the top, so its jobs may write\n", file; failed = 1 } }
	FNR == 1 { ends(); file = FILENAME; closed = 0 }
	{ line = $0; sub(/(^|[ \t])#.*/, "", line); sub(/[ \t]+$/, "", line) }
	line == "permissions: {}" { closed = 1 }
	line ~ /runs-on/ && line !~ /^ +runs-on: (ubuntu|windows)-[a-z0-9.]+$/ { bad("a job runs on one of GitHub'"'"'s own runners, such as runs-on: ubuntu-latest") }
	line ~ /: *["'"'"']?write/ { bad("a job may not write: nothing here publishes") }
	line ~ /secrets[.[]|secrets: *inherit/ { bad("no workflow has a secret: nothing here publishes") }
	line ~ /pull_request_target|workflow_run|issue_comment|repository_dispatch/ { bad("this event runs with more rights than a pull request") }
	line ~ /runs-on: / { jobs++ }
	END { ends(); if (!jobs) { print "no job was found to check"; failed = 1 } exit failed }
' "$dir"/*.y*ml
