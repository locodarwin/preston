#!/bin/sh
# Tries check-workflows.sh on workflows it must take and ones it must refuse.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
failed=0

try() { # wanted(takes|refuses) what
	cat >"$work/one.yml"
	if sh "$here/check-workflows.sh" "$work" >"$work/said"; then got=takes; else got=refuses; fi
	[ "$got" = "$1" ] || { echo "check-workflows.sh $got $2:"; cat "$work/said"; failed=1; }
}

good='permissions: {}
jobs:
  a:
    runs-on: ubuntu-latest
    permissions:
      contents: read'
echo "$good" | try takes "a plain job"
echo "$good" | sed 's/ubuntu-latest/windows-latest # with a note/' | try takes "a job on Windows"
echo "$good" | sed 's/ubuntu-latest/[self-hosted, big]/' | try refuses "a runner of one's own"
echo "$good" | sed 's/contents: read/packages: write/' | try refuses "a job that may write packages"
echo "$good" | sed 's/^permissions: {}/permissions: write-all/' | try refuses "a workflow that may write"
echo "$good" | sed 1d | try refuses "a workflow that doesn't say what it may do"
printf '%s\n    env:\n      KEY: ${{ secrets.KEY }}\n' "$good" | try refuses "a job with a secret"
printf 'on: pull_request_target\n%s\n' "$good" | try refuses "an event with more rights"
echo 'permissions: {}' | try refuses "a file with no job"
exit $failed
