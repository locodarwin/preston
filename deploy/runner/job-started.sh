#!/bin/bash
# The runner runs this before a job's first step (ACTIONS_RUNNER_HOOK_JOB_STARTED), and
# fails the job if it fails. It takes only what someone who can already write to the
# repository started: a push, or a run by hand. So a pull request from a fork, which could
# bring a workflow of its own asking for this runner, gets no further than here. The
# runner gives this script GitHub's own values and nothing the workflow set.
set -eu
if [ "${GITHUB_REPOSITORY:-}" != locodarwin/preston ]; then
	echo "::error::This runner is for locodarwin/preston, not ${GITHUB_REPOSITORY:-an unnamed repository}."
	exit 1
fi
case ${GITHUB_EVENT_NAME:-} in
push | workflow_dispatch) echo "Started by ${GITHUB_EVENT_NAME}." ;;
*)
	echo "::error::This runner takes a push or a run by hand, not ${GITHUB_EVENT_NAME:-an unnamed event}. See deploy/runner/README.md."
	exit 1
	;;
esac
