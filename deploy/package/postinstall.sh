#!/bin/sh
# After the package is installed or upgraded: the user Preston runs as, its
# settings readable by it, and Preston restarted if it was running. A first
# install does not start it, since its settings need a domain first.
set -e

# The first argument: deb's "configure" with the version before (empty on a
# first install), or rpm's count of versions installed (2 on an upgrade).
upgrade=''
case ${1-} in
configure) [ -n "${2-}" ] && upgrade=yes ;;
[2-9]) upgrade=yes ;;
esac

# Whether the user preston is one an install made: a system account that cannot
# sign in, as install.sh checks too. A person's own account of that name
# would own every library's data, so the package stops rather than use it.
system_preston() {
	uid=$(id -u preston)
	max=$(sed -n 's/^SYS_UID_MAX[[:space:]]\{1,\}\([0-9]\{1,\}\).*/\1/p' /etc/login.defs 2>/dev/null | tail -n 1)
	[ "$uid" -le "${max:-999}" ] || return 1
	shell=$(getent passwd preston | cut -d: -f7)
	case $shell in */nologin | */false) return 0 ;; esac
	return 1
}

if ! getent passwd preston >/dev/null; then
	useradd --system --home-dir /var/lib/preston --no-create-home \
		--shell "$(command -v nologin || echo /bin/false)" preston
elif ! system_preston; then
	echo "preston: a user called preston already exists and is not a system account; Preston would own its files. Rename it, or remove it, then install the package again." >&2
	exit 1
fi
chgrp preston /etc/preston/preston.toml

[ -d /run/systemd/system ] || exit 0
systemctl daemon-reload
if [ -n "$upgrade" ]; then
	systemctl try-restart preston
	exit 0
fi
systemctl is-enabled --quiet preston 2>/dev/null && exit 0
cat <<'MSG'

Preston is installed. Before starting it, set its domain in /etc/preston/preston.toml
(and email, if you have it). Then:

  sudo systemctl enable --now preston
  journalctl -u preston

The log gives the link that makes the first account. Preston listens on
127.0.0.1:8094 for a proxy in front of it; for Preston's own HTTPS instead,
the settings file says what to change. Data goes in /var/lib/preston.

MSG
