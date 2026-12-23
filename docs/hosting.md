# Running Preston

Preston is one program with the app, the server and its database inside. Its data is one folder. It uses little memory when idle, so a small server, a Raspberry Pi or a NAS is enough.

There is no release yet. Until there is one, the steps below that download something have nothing to download: build the image or the program yourself, as [Building it yourself](#building-it-yourself) shows.

- [What you need](#what-you-need)
- [With Docker or Podman](#with-docker-or-podman)
- [On Linux without containers](#on-linux-without-containers)
- [On a NAS](#on-a-nas)
- [The desktop app](#the-desktop-app)
- [The first account](#the-first-account)
- [Settings](#settings)
- [Backups](#backups)
- [Upgrading](#upgrading)
- [Keeping it safe](#keeping-it-safe)
- [Building it yourself](#building-it-yourself)
- [Releasing](#releasing)

## What you need

- **A computer that is always on**, with Docker or Podman, or Linux with systemd. To write on one computer alone, use the desktop app instead: it needs no server.
- **A domain or subdomain of its own**, such as `preston.example.com`. Preston can't live under a path such as `example.com/preston`. Passkeys need a name and HTTPS.
- **Email, if you have it.** Preston sends sign-in links and invitations through any SMTP service. Without one, it writes them to its log.

Preston listens on port **8094**, so it can run beside other apps that take 8080.

## With Docker or Podman

### With its own HTTPS

Caddy comes along and gets the certificate. Ports 80 and 443 must be free and open to the internet, and the domain must point at the machine.

1. Copy `deploy/compose.yaml`, `deploy/Caddyfile` and `deploy/.env.example` into a folder, and rename `.env.example` to `.env`.
2. In `.env`, set `PRESTON_DOMAIN`.
3. Run `docker compose up -d`.
4. Open the setup link from the log: see [The first account](#the-first-account).

### Behind a proxy you already run

1. Copy `deploy/compose.proxy.yaml` and `deploy/.env.example` into a folder, and rename `.env.example` to `.env`.
2. In `.env`, set `PRESTON_DOMAIN`.
3. Run `docker compose -f compose.proxy.yaml up -d`. Preston answers on `127.0.0.1:8094`, on this machine only.
4. Point the proxy for your domain at `http://127.0.0.1:8094`. Turn WebSockets on, since every open app keeps up to date over one, and pass `X-Forwarded-For`, as proxies do by default. If the proxy limits the size of requests, allow at least 260 MB so large files get through.
5. Open the setup link from the log.

Preston believes `X-Forwarded-For` only from the addresses in `PRESTON_TRUSTED_PROXIES`. That is how it tells visitors apart for its sign-in limits and the security log. The compose file trusts this machine. If the log says a request came through a proxy that isn't named, put the address it gives in `PRESTON_TRUSTED_PROXIES` in `.env`, and start Preston again.

If you change `PRESTON_BIND` so that other machines reach the port directly, set `PRESTON_TRUSTED_PROXIES` too. The comments in `compose.proxy.yaml` say to what, and why.

### Beside another app

The compose files name their project, network, ports and volumes for Preston, so it shares nothing with another app on the machine. Only one program can have ports 80 and 443: with two apps, use one proxy for both, and `compose.proxy.yaml` for Preston.

The network is `172.30.90.0/24`. If that is taken, set `PRESTON_SUBNET` in `.env`, with `PRESTON_IP_RANGE` and `PRESTON_CADDY_ADDRESS` for `compose.yaml`, or `PRESTON_GATEWAY` for `compose.proxy.yaml`.

## On Linux without containers

### The install script

`install.sh`, from a release, installs Preston on Linux with systemd, on amd64 or arm64. It downloads the program, checks it, makes a `preston` user, asks for the domain and whether Preston gets its own certificate or sits behind a proxy, and prints the link for the first account. Read it before running it: it runs as root.

```sh
sudo sh install.sh
```

`--help` lists its options. Run it again to upgrade. `--uninstall` removes Preston and keeps its data; `--uninstall --purge` deletes the data too.

Settings are in `/etc/preston/preston.toml`, which only root and Preston can read, so passwords belong there. Apply a change with `sudo systemctl restart preston`. The data is in `/var/lib/preston`.

### A package

A release has a `.deb` and an `.rpm` for amd64 and arm64. After installing one, set the domain in `/etc/preston/preston.toml`, then run `sudo systemctl enable --now preston`.

### By hand

A release's `preston_<version>_linux_<arch>.tar.gz` holds the program, a systemd unit (`preston.service`) and a drop-in for Preston's own HTTPS (`preston-https.conf`). Their comments give the commands. The Windows zip holds the program alone: `preston.exe serve` runs it in a terminal.

### Checking a download

`SHA256SUMS` catches a broken download. GitHub's attestation, `preston.intoto.jsonl`, shows that Preston's release workflow built the file from the release's tag, on the maintainer's own runner. With `gh` 2.49 or later:

```sh
gh attestation verify <file> --bundle preston.intoto.jsonl --repo locodarwin/preston \
  --signer-workflow locodarwin/preston/.github/workflows/release.yml \
  --source-ref refs/tags/<tag>
```

The install script does this by itself when `gh` is installed.

### Preston's own HTTPS

With `PRESTON_TLS_DOMAIN` set, Preston gets a certificate from Let's Encrypt, renews it and serves HTTPS on ports 443 and 80 with no proxy. The domain must point at the machine, with both ports open to the internet. The log says when the certificate is ready, or why it isn't.

## On a NAS

`deploy/nas/compose.yaml` runs Preston alone on port 8094, with its data in a folder of the NAS's. Set `PRESTON_BASE_URL`, the folder and, where the table says so, the user. These steps come from each NAS's own documentation and have not been tried with Preston on a real one yet.

| NAS | Data folder | User | Where to paste it |
|---|---|---|---|
| Synology (DSM 7.2) | `/volume1/docker/preston`, given to the image's user once: `sudo chown 65532:65532 /volume1/docker/preston` | leave out | Container Manager, Project, Create |
| TrueNAS SCALE (24.10) | a dataset with the Apps permissions preset, such as `/mnt/tank/apps/preston` | `"568:568"` | Apps, Discover Apps, Install via YAML |
| UGREEN (UGOS Pro) | `/volume1/docker/appdata/preston`; make it first | its owner's numbers, from `ls -lnd <folder>`, such as `"1000:10"` | Docker app, Project, Create |
| Unraid (6.12) | `/mnt/user/appdata/preston` | set by the template | see below |

On Unraid, copy `deploy/unraid/preston.xml` to `/boot/config/plugins/dockerMan/templates-user/my-preston.xml`, then choose it in Docker, Add Container.

The setup link is in the container's log. For a domain with HTTPS, point the NAS's reverse proxy, or one in a container, at port 8094 with WebSockets on. Then open Preston through it once: the log names the proxy's address, which goes in `PRESTON_TRUSTED_PROXIES`. Without a proxy, Preston answers at `http://<the NAS>:8094` on your network, where only email links and authenticator codes sign in.

## The desktop app

The desktop app is for Windows and Linux. It keeps libraries on the computer itself, with no server and no account, or connects to a server, and switches between them from its menu.

| | Linux | Windows |
|---|---|---|
| What to download | `Preston_<version>_amd64.AppImage` | `Preston_<version>_x64-setup.exe`, or the portable zip |
| Where your writing is | `~/.local/share/preston` | `%LOCALAPPDATA%\Preston Data` |
| The window's own files | `~/.local/share/com.locodarwin.preston` | `%LOCALAPPDATA%\com.locodarwin.preston` |

The Windows installer isn't signed by a certificate Windows knows, so Windows may warn about it: More info, then Run anyway.

**Updates.** The first screen, All places, has the choice: install updates when you close the app, when you choose, or never. The app looks at Preston's releases on GitHub once a day, and sends nothing about you. An update is installed only if it is signed with Preston's key. The portable copy doesn't update itself.

**Backing it up.** Close the app and copy the folder your writing is in.

## The first account

On its first start, Preston writes a one-time link to its log. It makes the first account, the server's admin:

```sh
docker compose logs preston | grep -o 'http[^" ]*/setup?token=[^" ]*'
```

If the link is lost, start Preston again: it prints a new one until one has been used. Everyone after that is invited from the app.

If you are locked out, the server can help:

```sh
docker compose exec preston preston user login-link you@example.com
docker compose exec preston preston user make-admin you@example.com
docker compose exec preston preston user reset-second-step you@example.com
```

### A book whose owner can't be reached

A private book is hidden from everyone who isn't in it, the server's admin too. If its owner can't be reached, whoever runs the server can give it to someone else in its library:

```sh
docker compose exec preston preston book list them@example.com
docker compose exec preston preston book hand-over <book-id> you@example.com
```

The list has each book's ID, library, date and size, and not its title. Whose it was and whose it is are both told, in the app and by email. The new owner has to be in the library, and not as a guest.

Private means hidden from the people using Preston. Whoever runs the computer it is on can read every book in the database and in the backups.

## Settings

Each setting is an environment variable, a flag to `preston serve`, or a line in a TOML file named by `PRESTON_CONFIG` or `--config`. A flag is the variable's name in lower case without `PRESTON_`, with hyphens (`--base-url`); in the file it has underscores (`base_url`). Flags win over the environment, which wins over the file. `preston config check` prints the settings in effect, with secrets hidden, and tries what must work.

| Setting | Default | |
|---|---|---|
| `PRESTON_BASE_URL` | `http://localhost:8094` | The address people use. The compose files make it from `PRESTON_DOMAIN`. |
| `PRESTON_LISTEN` | `127.0.0.1:8094` | Where the server listens. The image listens on `:8094` inside its container. |
| `PRESTON_DATA_DIR` | `data` (`/data` in the image) | The database, files, pictures and backups. |
| `PRESTON_DATABASE_URL` | SQLite in the data folder | `sqlite:///path/to/preston.db` or `postgres://user:password@host/preston`. |
| `PRESTON_SMTP_URL` | none: email goes to the log | `smtp://user:password@host:587` or `smtps://user:password@host:465`. |
| `PRESTON_MAIL_FROM` | `preston@` the address's host | Who Preston's email is from. |
| `PRESTON_TRUSTED_PROXIES` | none | Addresses or networks, separated by commas, whose `X-Forwarded-For` is believed. |
| `PRESTON_TLS_DOMAIN` | none: HTTPS is a proxy's | The domain Preston gets its own certificate for. |
| `PRESTON_TLS_EMAIL` | none | An address Let's Encrypt writes to about the certificate. |
| `PRESTON_TLS_CA` | Let's Encrypt | The ACME directory certificates come from. |
| `PRESTON_TLS_LISTEN` | `:443` | Where HTTPS is served, with a TLS domain set. |
| `PRESTON_TLS_HTTP_LISTEN` | `:80` | Where plain HTTP answers the certificate's checks and sends people to HTTPS. |
| `PRESTON_BACKUP` | `on` | The nightly backup. |
| `PRESTON_BACKUP_DIR` | `backups` in the data folder | Where backups go. |
| `PRESTON_BACKUP_HOUR` | `3` | The hour of the nightly backup, UTC. |
| `PRESTON_SIGN_IN_RATE` | `10` | Sign-in attempts a minute from one address, after a burst of twice as many. |
| `PRESTON_INVITE_RATE` | `2` | Invitations a person may send an hour, after a burst of ten times as many. |
| `PRESTON_OIDC_ALLOW_PRIVATE` | `off` | `on` lets signing in with your organization reach a provider inside your own network. |
| `PRESTON_IMAGE_LINK_ALLOW` | none | Addresses inside your network, as `IP:port`, that an image put in by its link may be fetched from. Everyone with an account can then have Preston fetch from them, so name only what holds nothing private. |
| `PRESTON_UPDATE_CHECK` | `off` | `on` asks GitHub once a day whether a newer Preston is out, sending nothing else. |
| `PRESTON_FORGET_SEALED` | `off` | `on`, for one start, gives up secrets that a lost `secret.key` can't open. See [Backups](#backups). |
| `PRESTON_LOG_FORMAT` | `json` | `json` or `text`. |
| `PRESTON_LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error`. |

SQLite suits one person or a small group. For Postgres, set `POSTGRES_PASSWORD` and `PRESTON_DATABASE_URL` in `.env` as the comments in `compose.yaml` say, and start with `docker compose --profile postgres up -d`. To move from one to the other, stop Preston and run `preston migrate-db --to <url>`.

## Backups

Every night, and before an upgrade changes the database, Preston copies its database into `backups` in the data folder. It keeps the newest of each of the last 7 days, 4 weeks and 6 months. Each is one SQLite file, whichever database is in use.

They do not cover:

- **Another machine.** The backups sit beside the database, so a failed disk takes both.
- **Files and pictures**, which are in `attachments` in the data folder. A file someone deletes stays there for as long as a kept backup names it, so that restoring that backup brings it back whole. That can take about six months.
- **`secret.key`** in the data folder, which opens what Preston keeps sealed in its database, such as authenticator keys and email passwords. Without it, a restored database starts only with `PRESTON_FORGET_SEALED=on`, and those have to be set up again.

So copy the whole data folder somewhere else as well:

```sh
docker run --rm -v preston_preston-data:/data:ro -v "$PWD":/out alpine \
  tar czf /out/preston-data-$(date +%F).tgz -C /data .
```

Stop Preston first if you can (`docker compose stop preston`, then `start`). In a copy made while it runs, `preston.db` may have been caught in the middle of a write. The files in `backups` in that same copy are whole, so restore the newest of those instead of using its `preston.db`.

To make a backup now, see what there is, and restore one:

```sh
docker compose exec preston preston backup now
docker compose exec preston preston backup list

docker compose stop preston
docker compose run --rm preston restore <file from backup list>
docker compose start preston
```

The database as it was is backed up before it is replaced.

A restore brings back who may see what as well. A book made private since the backup was made is open to its library again, and someone taken out of a book since is back in it.

## Upgrading

With Docker: `docker compose pull`, then `docker compose up -d`. With the install script, run it again. With a package, install the new one. By hand, replace the program and restart it.

A new version updates the database as it starts, after backing it up. Preston won't start on a database that a newer version has updated, so going back means restoring the backup made just before the upgrade. It won't start on the database of a test build from before the first settled version either: it says so and changes nothing. To choose when to upgrade, name a version in `.env`, such as `PRESTON_IMAGE=ghcr.io/locodarwin/preston:1.0.0`.

## Keeping it safe

- Use HTTPS whenever people reach Preston from the internet. Plain HTTP on port 8094 is only for a home network you trust.
- Set `PRESTON_TRUSTED_PROXIES` to your proxy's own address and nothing wider.
- Keep the data folder and its copies private. They hold every book and the server's secrets.
- Upgrade when a new version comes out.

## Building it yourself

The server's image, for the computer you are on:

```sh
podman build -t preston .          # or docker build
podman run --rm -p 127.0.0.1:8094:8094 -v preston-data:/data preston
```

`compose.yaml` builds the same image with `docker compose build`. For the program alone, `make build` makes `bin/preston`, with Go 1.26 and Node 24. `make desktop` makes the Linux desktop app in a container. The Windows app is built by the Release workflow, on Linux.

## Releasing

For the maintainer. A tag such as `v1.2.3` starts two workflows: Release builds the desktop app, the server programs and the packages, and publishes them; Image builds the container image. Nothing is published by a run by hand. Both run on the maintainer's own computer, which has to be on ([deploy/runner](../deploy/runner/README.md)).

No workflow can start the Windows app. Before tagging, run Release by hand, and try the installer and the portable zip it makes on a Windows computer.

The desktop app updates itself only from releases signed with a key that exists once, in the maintainer's hands. It has to be made before the first release: a copy installed without the public half never updates itself, and has to be replaced by hand.

1. Make the key pair, somewhere outside the repository, with a password:

   ```sh
   cd desktop && npm ci --ignore-scripts
   npx tauri signer generate -w ~/preston-updates.key
   ```

2. Put the contents of `~/preston-updates.key.pub` in `desktop/src-tauri/tauri.conf.json`, in place of `PUT-THE-PUBLIC-KEY-HERE`, and commit it.
3. On GitHub, in the repository's Settings, Environments, make an environment named `release`, and allow only tags matching `v*` to use it. Give it two secrets: `TAURI_SIGNING_PRIVATE_KEY`, the contents of `~/preston-updates.key`, and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.
4. Keep the key file and its password in a safe place, such as a password manager, with a second copy. If either is lost, no installed copy can be updated again.
5. Make the repository public before the release, after going through [the list for that](../deploy/runner/README.md#before-going-public), and then the container package too. The install script and the app's updates can't reach a private one, and GitHub attests only public ones.
