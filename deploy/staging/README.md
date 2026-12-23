# The staging server

Staging runs the newest commit on main whose tests passed, at the address in its `.env`'s `PRESTON_DOMAIN`, with test writing only. Nothing there is backed up off the server.

The server is shared. It also runs Mila and ExoZen, and one Caddy, the edge, serves all three. Preston runs without a Caddy of its own, as `deploy/compose.proxy.yaml` describes, and the edge sends its name to it.

## Layout

- `/srv/preston`, owned by the `prestondeploy` user: `compose.yaml`, a copy of `deploy/compose.proxy.yaml`, and `.env` (mode 600) with `PRESTON_DOMAIN`, `PRESTON_PORT` and `PRESTON_IMAGE`, which each deploy writes. Preston answers on 127.0.0.1:8082 only. Mila has 8080 and ExoZen 8081.
- `/srv/edge`, root's: the shared Caddy. Its files come from ExoZen's repository (`deploy/staging-edge/`, with the runbook in `docs/runbooks/edge.md`).
- `/usr/local/bin/preston-deploy`: the script of that name in this folder.
- The name is an A record at Cloudflare to the server's address, DNS only, so the edge gets its own certificate.
- `prestondeploy` is in the `docker` group. Its one key, in `~prestondeploy/.ssh/authorized_keys`, may run only the deploy script:

  ```
  command="/usr/local/bin/preston-deploy",restrict ssh-ed25519 AAAA... preston-staging
  ```

## A deploy by hand

From a checkout, with the web app built (`make web`):

```
VERSION=$(git describe --tags --always) COMMIT=$(git rev-parse --short HEAD) OUT=/tmp/preston.tar scripts/build-image.sh
```

Load the file on the server, tag it `preston:loaded`, and run `sudo -u prestondeploy preston-deploy --loaded`. It waits for Preston to answer, and puts the image before it back if it doesn't.

`sudo -u prestondeploy docker compose --project-directory /srv/preston logs -f preston` follows the log. On a new server the first start prints a one-time setup link there.

When `deploy/compose.proxy.yaml` changes, copy it to `/srv/preston/compose.yaml` again; deploys do not.

## The edge

A change to it (a new name, say) goes into ExoZen's `deploy/staging-edge/Caddyfile` and into `/srv/edge/conf/Caddyfile`, and takes effect with `sudo /srv/edge/reload.sh`. That checks the file, reloads Caddy without dropping a site, and puts the last good file back if anything fails. Never restart the edge by hand: it takes Mila and ExoZen down too.
