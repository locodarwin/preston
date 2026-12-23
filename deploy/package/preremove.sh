#!/bin/sh
# Before the package is removed, not upgraded: Preston stopped and disabled.
set -e
case ${1-} in
remove | 0)
	if [ -d /run/systemd/system ]; then
		systemctl disable --now preston >/dev/null 2>&1 || true
	fi
	;;
esac
