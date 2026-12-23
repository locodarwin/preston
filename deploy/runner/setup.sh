#!/bin/bash
# Sets up, or brings up to date, Preston's CI runners on this computer: the preston-ci user,
# the firewall that keeps its jobs off this computer, the home network and the tailnet,
# the image, and this many runner slots (3 unless told). Run it with sudo, from the
# repository, again after changing anything here: running it twice does no harm. The first
# time it asks for a fine-grained token. See README.md here.
#   sudo deploy/runner/setup.sh [slots]
#   sudo deploy/runner/setup.sh uninstall
set -eu
user=preston-ci
owner="Preston CI runners" # in the user's entry, which shows the user is this script's
table=preston_ci
home=/home/$user
say() { printf '%s\n' "$*"; }
fail() { printf 'setup.sh: %s\n' "$*" >&2; exit 1; }

action=${1:-3}
[ $# -le 1 ] || fail "one argument at most: how many slots, or uninstall"
case $action in
uninstall) ;;
[1-9]) count=$action ;;
*) fail "\"$action\" is neither a number of slots from 1 to 9 nor uninstall" ;;
esac
[ "$(id -u)" = 0 ] || fail "run it with sudo"
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)

exists() { id -u "$user" >/dev/null 2>&1; }
# Someone else's account of this name is never taken over, or deleted.
if exists; then
	[ "$(getent passwd "$user" | cut -d: -f5)" = "$owner" ] || fail "there is a user $user that this script did not make"
fi
# From /, since the user cannot enter the folder this runs from (one in someone's home).
as_user() { (cd / && runuser -u "$user" -- env XDG_RUNTIME_DIR="/run/user/$(id -u "$user")" HOME="$home" "$@"); }
slots() { as_user systemctl --user list-units --all --plain --no-legend 'preston-runner@*' | awk '{print $1}'; }

if [ "$action" = uninstall ]; then
	if exists; then
		if [ -S "/run/user/$(id -u "$user")/bus" ]; then
			for unit in $(slots); do
				as_user systemctl --user disable --now "$unit" || true
			done
		fi
		loginctl disable-linger "$user" || true
		loginctl terminate-user "$user" 2>/dev/null || true
		for _ in $(seq 1 30); do pgrep -u "$user" >/dev/null || break; sleep 0.5; done
		pkill -KILL -u "$user" || true
		sleep 1
		# Its home goes too: the token, the images and the containers.
		userdel --remove "$user" || fail "$user could not be removed; run this again once nothing of its is running"
	fi
	rm -f /etc/systemd/user/preston-runner@.service
	rm -rf /opt/preston-runner
	# The firewall last, so that no job is ever without it.
	systemctl disable --now preston-ci-firewall.service 2>/dev/null || true
	rm -f /etc/systemd/system/preston-ci-firewall.service /etc/nftables/preston-ci.nft
	systemctl daemon-reload
	say "Preston's runners are gone from this computer. On GitHub, delete the token, and any"
	say "runner the repository still lists as offline (Settings, Actions, Runners)."
	exit 0
fi

for tool in podman nft jq curl runuser loginctl; do
	command -v "$tool" >/dev/null || fail "it needs $tool"
done
playwright=$(jq -er '.devDependencies["@playwright/test"]' "$repo/web/package.json")
[[ $playwright =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "web/package.json does not pin @playwright/test to one version"

# The user, with a home no container sees, and its systemd running without a login.
exists || useradd --create-home --home-dir "$home" --shell /usr/sbin/nologin --comment "$owner" "$user"
chmod 0700 "$home"
uid=$(id -u "$user")
# useradd gives a new user its own range of IDs for rootless containers.
for f in /etc/subuid /etc/subgid; do
	grep -q "^$user:" "$f" || fail "$user has no range in $f: add one that no other user's overlaps"
done

# The firewall, loaded before the user's systemd (and so any runner) starts.
install -D -m 0644 "$here/firewall.nft" /etc/nftables/preston-ci.nft
cat > /etc/systemd/system/preston-ci-firewall.service <<UNIT
[Unit]
Description=Keep Preston's CI jobs off this computer, the home network and the tailnet
Before=user@$uid.service network-pre.target
Wants=network-pre.target

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/sbin/nft -f /etc/nftables/preston-ci.nft
ExecStop=/usr/sbin/nft delete table inet $table

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable preston-ci-firewall.service
# Loading the file replaces the table in one step; stopping the service first would leave
# a running job without it for a moment.
/usr/sbin/nft -f /etc/nftables/preston-ci.nft
systemctl start preston-ci-firewall.service
nft list table inet $table >/dev/null || fail "the firewall did not load, so no runner is started"
loginctl enable-linger "$user"

# What the slots run, where the user cannot change it.
install -d -m 0755 /opt/preston-runner /opt/preston-runner/desktop
install -m 0644 "$here/Containerfile" "$here/entrypoint.sh" "$here/job-started.sh" /opt/preston-runner/
install -m 0644 "$repo/desktop/scripts/Containerfile" /opt/preston-runner/desktop/
install -m 0755 "$here/slot.sh" /opt/preston-runner/
install -m 0644 "$here/preston-runner@.service" /etc/systemd/user/

# The token that asks GitHub for each job's registration.
auth=$home/.config/preston-runner/auth
if [ ! -s "$auth" ]; then
	say "A fine-grained token for locodarwin/preston only, with Administration: read and write"
	say "(GitHub, Settings, Developer settings, Fine-grained tokens). It is kept in $auth."
	read -rsp "Token: " token
	echo
	case $token in '' | *[!A-Za-z0-9_]*) fail "that is not a token; nothing is kept" ;; esac
	install -d -o "$user" -g "$user" -m 0700 "$home/.config" "$home/.config/preston-runner"
	(umask 077 && printf 'Authorization: Bearer %s\n' "$token" > "$auth")
	chown "$user:$user" "$auth"
	unset token
fi

for _ in $(seq 1 20); do [ -S "/run/user/$uid/bus" ] && break; sleep 0.5; done
say "Building the image; the first time takes a few minutes and about 8 GB in $home."
as_user podman build -q -t localhost/preston-desktop-build:latest -f /opt/preston-runner/desktop/Containerfile /opt/preston-runner/desktop >/dev/null
as_user podman build -q -t localhost/preston-runner:latest --build-arg "PLAYWRIGHT_VERSION=$playwright" /opt/preston-runner >/dev/null
as_user podman image prune -f >/dev/null
as_user /opt/preston-runner/slot.sh check

# The slots: this many on, any beyond them off.
as_user systemctl --user daemon-reload
for unit in $(slots); do
	n=${unit#preston-runner@}
	n=${n%.service}
	[ "$n" -le "$count" ] || as_user systemctl --user disable --now "$unit"
done
for i in $(seq 1 "$count"); do
	as_user systemctl --user enable "preston-runner@$i.service" >/dev/null 2>&1
	as_user systemctl --user restart "preston-runner@$i.service"
done
as_user systemctl --user --no-pager --plain list-units 'preston-runner@*'
