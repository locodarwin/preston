# Running Preston

Preston is one program with the app, the server and its database inside. Its data is one folder. It uses little memory when idle, so a small server, a Raspberry Pi or a NAS is enough.

There is no release yet and nothing to download: no program, no package and no container image. Everything below starts from a copy of this repository.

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
- [The app's own updates](#the-apps-own-updates)

## What you need

- **A computer that is always on**, with Docker or Podman, or Linux with systemd. To keep notes on one computer alone, use the desktop app instead: it needs no server.
- **A domain or subdomain of its own**, such as `preston.example.com`. Preston can't live under a path such as `example.com/preston`. Passkeys need a name and HTTPS, and so does starting Preston in a browser with no connection. At a plain HTTP address, Preston goes on working when the connection goes, but only while it stays open.
- **Email, if you have it.** Preston sends sign-in links and invitations through any SMTP service. Without one, it writes them to its log, and whoever invites someone gets the link to hand over.

Preston listens on port **8094**, so it can run beside other apps that take 8080.

## With Docker or Podman

The compose files build Preston's image from the repository, so run them in its `deploy` folder. `podman compose` works in place of `docker compose`.

### With its own HTTPS

Caddy comes along and gets the certificate. Ports 80 and 443 must be free and open to the internet, and the domain must point at the machine.

1. In `deploy`, copy `.env.example` to `.env`, and set `PRESTON_DOMAIN` in it.
2. Run `docker compose up -d --build`.
3. Open the setup link from the log: see [The first account](#the-first-account).

### Behind a proxy you already run

1. In `deploy`, copy `.env.example` to `.env`, and set `PRESTON_DOMAIN` in it.
2. Run `docker compose -f compose.proxy.yaml up -d --build`. Preston answers on `127.0.0.1:8094`, on this machine only.
3. Point the proxy for your domain at `http://127.0.0.1:8094`. Turn WebSockets on, since every open app keeps up to date over one, and pass `X-Forwarded-For`, as proxies do by default. If the proxy limits the size of requests, allow at least 260 MB so large files get through.
4. Open the setup link from the log.

Preston believes `X-Forwarded-For` only from the addresses in `PRESTON_TRUSTED_PROXIES`. That is how it tells visitors apart for its sign-in limits and the security log. The compose file trusts this machine. If the log says a request came through a proxy that isn't named, put the address it gives in `PRESTON_TRUSTED_PROXIES` in `.env`, and start Preston again.

If you change `PRESTON_BIND` so that other machines reach the port directly, set `PRESTON_TRUSTED_PROXIES` too. The comments in `compose.proxy.yaml` say to what, and why.

### Beside another app

The compose files name their project, network, ports and volumes for Preston, so it shares nothing with another app on the machine. Only one program can have ports 80 and 443: with two apps, use one proxy for both, and `compose.proxy.yaml` for Preston.

The network is `172.30.94.0/24`. If that is taken, set `PRESTON_SUBNET` in `.env`, with `PRESTON_IP_RANGE` and `PRESTON_CADDY_ADDRESS` for `compose.yaml`, or `PRESTON_GATEWAY` for `compose.proxy.yaml`.

## On Linux without containers

These steps need the files that this makes in `bin/release`, with Go 1.26 and Node 24. The version is yours to choose, as three numbers:

```sh
make release-bins VERSION=v0.1.0
```

### The install script

`deploy/install.sh` installs Preston on Linux with systemd, on amd64 or arm64. It checks the program, makes a `preston` user, asks for the domain and whether Preston gets its own certificate or sits behind a proxy, and prints the link for the first account. Read it before running it: it runs as root.

```sh
sudo sh deploy/install.sh --from bin/release --version v0.1.0
```

`--help` lists its options. Run it again with a newer version to upgrade. `--uninstall` removes Preston and keeps its data; `--uninstall --purge` deletes the data too.

Settings are in `/etc/preston/preston.toml`, which only root and Preston can read, so passwords belong there. Apply a change with `sudo systemctl restart preston`. The data is in `/var/lib/preston`.

### A package

`make release-packages`, after `make release-bins`, makes a `.deb` and an `.rpm` for amd64 and arm64. It needs `dpkg-deb` and `rpmbuild`. After installing one, set the domain in `/etc/preston/preston.toml`, then run `sudo systemctl enable --now preston`.

### By hand

`preston_<version>_linux_<arch>.tar.gz` holds the program, a systemd unit (`preston.service`) and a drop-in for Preston's own HTTPS (`preston-https.conf`). Their comments give the commands. The Windows zip holds the program alone: `preston.exe serve` runs it in a terminal.

### Preston's own HTTPS

With `PRESTON_TLS_DOMAIN` set, Preston gets a certificate from Let's Encrypt, renews it and serves HTTPS on ports 443 and 80 with no proxy. The domain must point at the machine, with both ports open to the internet. The log says when the certificate is ready, or why it isn't.

## On a NAS

`deploy/nas/compose.yaml` runs Preston alone on port 8094, with its data in a folder of the NAS's. These steps come from each NAS's own documentation and have not been tried with Preston on a real one yet.

First the image. Build it on a computer with the same kind of processor as the NAS, copy the file over, and load it there in a terminal:

```sh
docker build -t localhost/preston .
docker save -o preston.tar localhost/preston
sudo docker load -i preston.tar     # on the NAS
```

Then set `PRESTON_BASE_URL`, the folder and, where the table says so, the user in the compose file, and paste it in.

| NAS | Data folder | User | Where to paste it |
|---|---|---|---|
| Synology (DSM 7.2) | `/volume1/docker/preston`, given to the image's user once: `sudo chown 65532:65532 /volume1/docker/preston` | leave out | Container Manager, Project, Create |
| TrueNAS SCALE (24.10) | a dataset with the Apps permissions preset, such as `/mnt/tank/apps/preston` | `"568:568"` | Apps, Discover Apps, Install via YAML |
| UGREEN (UGOS Pro) | `/volume1/docker/appdata/preston`; make it first | its owner's numbers, from `ls -lnd <folder>`, such as `"1000:10"` | Docker app, Project, Create |

`deploy/unraid/preston.xml` is a template for Unraid. It can't be used yet, since Unraid takes images only from a registry.

The setup link is in the container's log. For a domain with HTTPS, point the NAS's reverse proxy, or one in a container, at port 8094 with WebSockets on. Then open Preston through it once: the log names the proxy's address, which goes in `PRESTON_TRUSTED_PROXIES`. Without a proxy, Preston answers at `http://<the NAS>:8094` on your network, where only email links and authenticator codes sign in.

## The desktop app

The desktop app is for Windows and Linux. It keeps notebooks on the computer itself, with no server and no account, or connects to a server, and switches between them from its menu.

`make desktop` and `make desktop-windows` build it in a container and leave it in `bin/desktop`. Add `APP_VERSION=0.1.0` for a version number.

| | Linux | Windows |
|---|---|---|
| The file | `Preston_<version>_amd64.AppImage` | `Preston_<version>_x64-setup.exe`, or the portable zip |
| Where your notes are | `~/.local/share/preston` | `%LOCALAPPDATA%\Preston Data` |
| The window's own files | `~/.local/share/com.locodarwin.preston` | `%LOCALAPPDATA%\com.locodarwin.preston` |

The Windows app is built on Linux and has not been started on Windows yet. Its installer isn't signed by a certificate Windows knows, so Windows may warn about it: More info, then Run anyway.

**Updates.** The app doesn't update itself yet: see [The app's own updates](#the-apps-own-updates). Build a newer one and put it in place of the old.

**Backing it up.** Close the app and copy the folder your notes are in.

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

### A subnotebook whose owner can't be reached

A private subnotebook is hidden from everyone who isn't in it, the server's admin too. If its owner can't be reached, whoever runs the server can give it to someone else in its notebook:

```sh
docker compose exec preston preston subnotebook list them@example.com
docker compose exec preston preston subnotebook hand-over <subnotebook-id> you@example.com
```

The list has each subnotebook's ID, notebook, date and size, and not its name. Whose it was and whose it is are both told, in the app and by email. The new owner has to be in the notebook, and not as a guest.

Private means hidden from the people using Preston, and so does Unfiled. Whoever runs the computer it is on can read every note in the database and in the backups.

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
| `PRESTON_IMAP_URL` | none | The mailbox people [email notes to](#emailing-notes-in), such as `imaps://user:password@host:993/INBOX`. |
| `PRESTON_INBOUND_ADDRESS` | none | What a person's address there looks like, such as `preston+{token}@example.com`. |
| `PRESTON_IMAP_POLL` | `60` | How often to look in that mailbox, in seconds. |
| `PRESTON_IMAP_AFTER` | `keep` | `delete` deletes mail from it that is a note now, whole. |
| `PRESTON_TRUSTED_PROXIES` | none | Addresses or networks, separated by commas, whose `X-Forwarded-For` is believed. |
| `PRESTON_TLS_DOMAIN` | none: HTTPS is a proxy's | The domain Preston gets its own certificate for. |
| `PRESTON_TLS_EMAIL` | none | An address Let's Encrypt writes to about the certificate. |
| `PRESTON_TLS_CA` | Let's Encrypt | The ACME directory certificates come from. |
| `PRESTON_TLS_LISTEN` | `:443` | Where HTTPS is served, with a TLS domain set. |
| `PRESTON_TLS_HTTP_LISTEN` | `:80` | Where plain HTTP answers the certificate's checks and sends people to HTTPS. |
| `PRESTON_BACKUP` | `on` | The nightly backup. |
| `PRESTON_BACKUP_DIR` | `backups` in the data folder | Where backups go. |
| `PRESTON_BACKUP_HOUR` | `3` | The hour of the nightly backup, UTC. |
| `PRESTON_EXPORT_DIR` | none | A folder for a readable [export](#exports-to-a-folder) of the notes every day. |
| `PRESTON_EXPORT_HOUR` | `4` | The hour of that export, UTC. |
| `PRESTON_EXPORT_KEEP` | `3` | How many of those exports are kept. |
| `PRESTON_SIGN_IN_RATE` | `10` | Sign-in attempts a minute from one address, after a burst of twice as many. |
| `PRESTON_INVITE_RATE` | `2` | Invitations a person may send an hour, after a burst of ten times as many. |
| `PRESTON_OIDC_ALLOW_PRIVATE` | `off` | `on` lets signing in with your organization reach a provider inside your own network. |
| `PRESTON_IMAGE_LINK_ALLOW` | none | Addresses inside your network, as `IP:port`, that an image put in by its link may be fetched from. Everyone with an account can then have Preston fetch from them, so name only what holds nothing private. |
| `PRESTON_UPDATE_CHECK` | `off` | `on` asks GitHub once a day whether a newer Preston is out, sending nothing else. There is no release for it to find yet. |
| `PRESTON_ASK_URL`, `PRESTON_ASK_MODEL`, `PRESTON_ASK_KEY` | none | A language model that answers questions about notes. See [Language model](#language-model). |
| `PRESTON_MEANING_URL`, `PRESTON_MEANING_MODEL`, `PRESTON_MEANING_KEY` | none | One that finds notes by what they mean. |
| `PRESTON_SPEECH_URL`, `PRESTON_SPEECH_MODEL`, `PRESTON_SPEECH_KEY` | none | A server that turns voice notes into text. |
| `PRESTON_FORGET_SEALED` | `off` | `on`, for one start, gives up secrets that a lost `secret.key` can't open. See [Backups](#backups). |
| `PRESTON_LOG_FORMAT` | `json` | `json` or `text`. |
| `PRESTON_LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error`. |

SQLite suits one person or a small group. For Postgres, set `POSTGRES_PASSWORD` and `PRESTON_DATABASE_URL` in `.env` as the comments in `compose.yaml` say, and start with `docker compose --profile postgres up -d`. To move from one to the other, stop Preston and run `preston migrate-db --to <url>`.

## Emailing notes in

People can send or forward an email to a private address of theirs and find it as a note in their Unfiled. For that, Preston reads a mailbox you give it over IMAP, about once a minute, so nothing new on your server is open to the internet. Set both of these and restart Preston:

```sh
PRESTON_IMAP_URL=imaps://user:password@imap.example.com:993/INBOX
PRESTON_INBOUND_ADDRESS=preston+{token}@example.com
```

Each person then makes their address in Settings, Email to notes. `preston config check` tries the mailbox without reading anything, and Settings, Admin shows how the last look in it went.

**The address.** `{token}` stands for each person's private part. The address has to deliver to the mailbox. Either of these does:

- `preston+{token}@example.com`, for the mailbox `preston@example.com` of a provider that delivers `preston+anything@` to it. Most do. Send yourself a test first.
- `{token}@in.example.com`, for a domain or subdomain that delivers everything to one mailbox.

**The mailbox.** `imaps://` is encrypted from the start, usually on port 993. `imap://` turns to it with STARTTLS, usually on port 143. Write characters such as `@` in the user name or password as `%40`. The path names the folder. Preston signs in with a password: many providers want an app password for that, made in the account's settings. Outlook.com and Microsoft 365 take no password over IMAP, so they don't work. For a certificate of your own that no authority signed, add `?verify=off`. On the same machine with no encryption, add `?tls=none`.

A mailbox of its own is best. In one with other mail, Preston reads the headers of everything to find its own addresses, and the rest of a message only when someone here takes mail from its sender. It starts from the newest mail, marks nothing as read and leaves everything there.

With `PRESTON_IMAP_AFTER=delete` it deletes the mail that became a note with all that was in it. The rest stays in the mailbox: what was turned away, what could not be read, and mail that something is missing of in its note, which says so at the end.

**What is tried again.** Mail over someone's daily limit, and mail with files while the disk is almost full, is tried again every hour, for up to 30 days. A message that the mail server can't hand over is tried three times, over more than an hour, and is then passed over and listed as not made a note. Other mail does not wait for any of these. A connection that breaks never counts against a message.

**What keeps strangers out.** The From line of an email can be faked. Preston goes by the checks that the receiving mail server writes on each message (Authentication-Results), and turns away what fails them:

- Mail that passes, for the domain it says it is from, is taken.
- Mail with such a header that proves nothing is turned away, as is mail that fails. That is a header without a result for SPF, DKIM or DMARC, one that says `none`, and one whose results are for another domain. If mail from a sender you know is turned away like this, their domain has none of the three set up.
- Mail with no such header at all is taken. The mail server does not write any then, and a sender could add one, so turning it away would keep nobody out. That leaves only the private address itself to go by, so pick a provider that writes the header.

Mail to an address nobody has is dropped, and nobody is ever answered. An address makes at most 50 notes a day, of 200 MB together.

The addresses are sealed in the database with `secret.key`. The mailbox's password is only in Preston's settings.

## Language model

Preston has none of its own, and sends nobody's notes anywhere until you give it one. It takes any that speaks the common chat completions and embeddings API: a program on your own computer or network, or a service. Set it in Settings, Admin, Language model, where Try it says whether it answers, or with the variables above, which win over what is set there.

There are two, and either works without the other. One writes: it answers questions and sums up notes. The other, for embeddings, says what a text means, which finds notes by it. They may be at one address or at two. An address is where the API begins, such as `http://192.168.1.20:11434/v1`. From a container, `localhost` is the container itself, so use the computer's own address.

- **Preston reaches only the addresses you set,** and follows them nowhere else.
- **Each person turns it on** for the notebooks they own, in Settings, Ask your notes, and is told the name of the computer their notes go to. If you set a model on another computer, it is off for everyone until they turn it on again.
- **What is sent** is the pieces of notes that a question is answered from, a note that is summed up, and, to find by meaning, each note once and again after it changes. The model gets it in plain text over `http://`, so for one outside your network use an `https://` address.
- **What notes mean is kept** in the database, about a kilobyte for each half page. It is made again from the notes if it is lost.

A third, for speech, turns voice notes into text. It is a server with the common transcriptions API (`/audio/transcriptions`), as servers for Whisper have, set in the same place and turned on by the same choice. Its address begins the same way, such as `http://192.168.1.20:8000/v1`. A recording is sent when someone presses Turn into text on its player, or, if they chose that, when they have recorded it: the sound alone, without its name or anything of the note. An hour of speech can take a small computer an hour, and is given up after 75 minutes. A proxy in front of Preston has to let an answer take that long; Preston writes an empty line every 20 seconds meanwhile.

Nothing in Preston waits for the model. When it doesn't answer, asking says so, and the rest goes on.

## Backups

Every night, and before an upgrade changes the database, Preston copies its database into `backups` in the data folder. It keeps the newest of each of the last 7 days, 4 weeks and 6 months. Each is one SQLite file, whichever database is in use.

They do not cover:

- **Another machine.** The backups sit beside the database, so a failed disk takes both.
- **Files and pictures**, which are in `attachments` in the data folder. A file someone deletes stays there for as long as a kept backup names it, so that restoring that backup brings it back whole. That can take about six months.
- **`secret.key`** in the data folder, which opens what Preston keeps sealed in its database, such as authenticator keys and the language model's key. Without it, a restored database starts only with `PRESTON_FORGET_SEALED=on`, and those have to be set up again.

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

What was written since the backup is not in the restored database, but it may still be on the computers and phones people use. Each finds out that the server was restored before it sends anything, puts what the server no longer has in that person's Recovered text, and says so. Nothing goes back into the notes by itself. So after a restore:

- Ask people to open Preston on every device they wrote on, and to look at Recovered text there, in the left pane.
- Someone who signed in after the backup was made has to sign in again, with the same account. Their writing waits on the device for 30 days.
- Someone whose account was made after the backup has to be invited again. That is a new account, and it can't open what the old one left on the device.

Use `preston restore` rather than copying a database file into place. If you do copy one, stop Preston first, and delete `preston.db-wal` and `preston.db-shm` along with the old `preston.db`. Leave `database-count.json` where it is: Preston sees by it that the database is an older one. It can't see that if the whole data folder or disk is put back as it was, or if Preston has not been stopped or started, or made a backup, since the copy was made. Devices then notice only while less has been written on the server than they had, and newer writing on them can be lost. To be sure in that case, put back the data folder and then run `preston restore` with the newest file in its `backups`.

A restore brings back who may see what as well. A subnotebook made private since the backup was made is open to its notebook again, someone taken out of a subnotebook since is back in it, and a note is where it was then.

## Exports to a folder

Backups are for Preston. For a copy of the notes that you can read without it, set `PRESTON_EXPORT_DIR` to a folder on the server. Preston then writes all the notes there every day as Markdown files, with their pictures and files beside them, in a new folder named by the date. It keeps the newest three, or as many as `PRESTON_EXPORT_KEEP` says, and removes nothing else.

- The folder has to be there, and Preston has to be allowed to write to it. Preston never makes it. If it is on another disk or a share, use a folder inside that rather than the mount point itself: then an export fails while the disk is not mounted, instead of filling the disk below it. In a container, mount the folder and give its path inside.
- An export has what the admins of this Preston see. With more than one admin, each has a folder. Notes that other people keep to themselves, in their Unfiled or in private subnotebooks, are not in it, and neither are earlier versions and the trash.
- Whoever can read the folder can read the notes. Nothing in it is encrypted.
- One that fails leaves the earlier ones as they are. Settings, Admin shows when an export last worked and what went wrong, and the admins get an email about the first failure.
- Each notebook's folder can go back into any Preston: pack it as a .zip and import it.

## Upgrading

Get the newer code, then: with Docker, run the same `docker compose up` with `--build` again. With the install script, build the new version and run the script again. With a package, install the new one. By hand, replace the program and restart it.

A new version updates the database as it starts, after backing it up. Preston won't start on a database that a newer version has updated, so going back means restoring the backup made just before the upgrade. It won't start on the database of a test build from before the first settled version either: it says so and changes nothing.

## Keeping it safe

- Use HTTPS whenever people reach Preston from the internet. Plain HTTP on port 8094 is only for a home network you trust.
- Set `PRESTON_TRUSTED_PROXIES` to your proxy's own address and nothing wider.
- Keep the data folder and its copies private. They hold every note and the server's secrets.
- Upgrade when a new version comes out.

## Building it yourself

The program alone, with Go 1.26 and Node 24, is `make build`, which makes `bin/preston`. The server's image, for the computer you are on:

```sh
podman build -t localhost/preston .          # or docker build
podman run --rm -p 127.0.0.1:8094:8094 -v preston-data:/data localhost/preston
```

`make release-bins`, `make release-packages`, `make desktop` and `make desktop-windows` make the rest. The Packages workflow (on GitHub, Actions, Packages, Run workflow) builds the same and keeps it with the run for a week.

## The app's own updates

The desktop app has the code to update itself from Preston's releases on GitHub, when it is closed or when you say so. It is off: there are no releases, and the app has no key to check them with. A copy installed before there is a key never updates itself, and has to be replaced by hand.

For the maintainer, what it takes to turn it on:

1. Make the key pair, somewhere outside the repository, with a password:

   ```sh
   cd desktop && npm ci --ignore-scripts
   npx tauri signer generate -w ~/preston-updates.key
   ```

2. Put the contents of `~/preston-updates.key.pub` in `desktop/src-tauri/tauri.conf.json`, in place of `PUT-THE-PUBLIC-KEY-HERE`, and commit it. This key is Preston's alone: never use another app's.
3. Keep the key file and its password in a safe place, such as a password manager, with a second copy. If either is lost, no installed copy can be updated again.
4. For a release, build both apps with the same `APP_VERSION`, and sign them:

   ```sh
   export TAURI_SIGNING_PRIVATE_KEY="$(cat ~/preston-updates.key)" TAURI_SIGNING_PRIVATE_KEY_PASSWORD=...
   desktop/scripts/sign-updates.sh bin/desktop 1.0.0
   ```

   That writes `latest.json`, which belongs in the release beside the two apps. The repository has to be public for installed copies to reach it.
