#!/bin/sh
# After the package is removed: systemd told, and where the data still is.
set -e
[ -d /run/systemd/system ] && systemctl daemon-reload || true
case ${1-} in
remove | purge | 0)
	if [ -d /var/lib/preston ]; then
		echo "Preston's data is still in /var/lib/preston, and the user preston is kept."
		echo "Delete them yourself if you are done with them: sudo rm -rf /var/lib/preston && sudo userdel preston"
	fi
	;;
esac
